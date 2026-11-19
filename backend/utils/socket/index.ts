import { Server, Socket } from "socket.io";
import { Server as HTTPServer } from "http";
import jwt from "jsonwebtoken";
import Chat from "../../models/Chat";
import Message from "../../models/Message";
import mongoose from "mongoose";

// Holds the global Socket.IO server instance so other modules (like HTTP controllers) can access it
let io: Server | null = null;

// Extend the Socket interface to tell TypeScript that socket.data can store authenticated user information
interface AuthenticatedSocket extends Socket {
    data: {
        user?: {
            id: string;
            email: string;
        };
    };
}

export const initializeSocket = (server: HTTPServer): void => {
    // Configure CORS origins so only our trusted frontend URLs can connect to this WebSocket server
    const allowedOrigins = [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3000"
    ];
    if (process.env.FRONTEND_URL) {
        const url = process.env.FRONTEND_URL;
        allowedOrigins.push(url);
        if (url.endsWith("/")) {
            allowedOrigins.push(url.slice(0, -1));
        }
    }

    // Create the Socket.IO server attached to the existing HTTP server
    io = new Server(server, {
        cors: {
            origin: allowedOrigins,
            methods: ["GET", "POST"],
            credentials: true,
        },
    });

    // =========================================================================
    // 1. HANDSHAKE AUTHENTICATION MIDDLEWARE
    // =========================================================================
    // This runs ONCE before any socket connection is accepted.
    // If the client does not provide a valid JWT token, we reject the connection immediately.
    // This stops unauthorized users from even establishing a WebSocket connection.
    io.use((socket: Socket, next) => {
        // Extract the token either from the auth object (sent by socket.io-client)
        // or from standard HTTP authorization headers
        const token =
            socket.handshake.auth?.token ||
            socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, "");

        if (!token) {
            console.warn(`[Socket] Connection rejected: No auth token provided (socket ${socket.id})`);
            return next(new Error("Authentication error: Token required"));
        }

        try {
            // Verify and decode the JWT token using our secret key
            const secret = process.env.JWT_SECRET || "abcd";
            const decoded = jwt.verify(token, secret) as { id: string; email: string };

            // Store the authenticated user on socket.data so all subsequent events know who this is
            socket.data.user = decoded;
            next(); // Handshake approved, proceed to connect
        } catch (err) {
            console.warn(`[Socket] Connection rejected: Invalid token (socket ${socket.id})`);
            return next(new Error("Authentication error: Invalid or expired token"));
        }
    });

    // =========================================================================
    // 2. CONNECTION & EVENT LISTENERS
    // =========================================================================
    io.on("connection", (socket: AuthenticatedSocket) => {
        const userId = socket.data.user?.id;
        console.log(`[Socket] Authenticated user connected: ${userId} (socket ${socket.id})`);

        // ---------------------------------------------------------------------
        // EVENT: joinChat
        // Allows a user to subscribe to real-time events for a specific chat room.
        // SECURITY CHECK: Verifies that the user is actually a participant of the chat.
        // ACKNOWLEDGEMENT: Calls the client's callback function so the client knows it joined.
        // ---------------------------------------------------------------------
        socket.on("joinChat", async (chatId: string, callback?: (res: any) => void) => {
            try {
                // Ensure chatId is a valid MongoDB ObjectId format
                if (!chatId || !mongoose.Types.ObjectId.isValid(chatId)) {
                    if (callback) callback({ status: "error", message: "Invalid chat ID" });
                    return;
                }

                // Look up the chat document in the database
                const chat = await Chat.findById(chatId);
                if (!chat) {
                    if (callback) callback({ status: "error", message: "Chat not found" });
                    return;
                }

                // Authorization check: Is the authenticated user in this chat's participants list?
                const isParticipant = chat.participants.some(
                    (p) => p.toString() === userId
                );

                if (!isParticipant) {
                    console.warn(`[Socket] Unauthorized room join attempt: user ${userId} to chat ${chatId}`);
                    if (callback) callback({ status: "error", message: "Not authorized to join this chat" });
                    return;
                }

                // Add the socket to the room so it receives broadcast messages sent to this chatId
                socket.join(chatId);
                console.log(`[Socket] User ${userId} joined room ${chatId}`);

                // Send success acknowledgement back to the sender
                if (callback) callback({ status: "ok", chatId });
            } catch (err) {
                console.error("[Socket] joinChat error:", err);
                if (callback) callback({ status: "error", message: "Failed to join chat" });
            }
        });

        // ---------------------------------------------------------------------
        // EVENT: sendMessage (Direct WebSocket ingestion with Delivery ACK)
        // Allows clients to send messages directly over the persistent WebSocket.
        // Steps: Validate -> Idempotency Check -> DB Save -> Room Broadcast -> Sender ACK
        // ---------------------------------------------------------------------
        socket.on("sendMessage", async (data: any, callback?: (res: any) => void) => {
            try {
                const { chatId, content, type = "text", metadata, clientMessageId } = data;

                // Basic validation: must have chat ID and message text
                if (!chatId || !content) {
                    if (callback) callback({ status: "error", message: "chatId and content required" });
                    return;
                }

                // Verify the chat exists and user is an authorized participant
                const chat = await Chat.findById(chatId);
                if (!chat || !chat.participants.some((p) => p.toString() === userId)) {
                    if (callback) callback({ status: "error", message: "Unauthorized or chat not found" });
                    return;
                }

                // IDEMPOTENCY CHECK:
                // If the client generated a clientMessageId (UUID), check if it already exists.
                // If yes, it's a network retry. We return the existing message without creating a duplicate.
                if (clientMessageId) {
                    const existing = await Message.findOne({ chatId, clientMessageId });
                    if (existing) {
                        if (callback) callback({ status: "ok", data: existing, duplicate: true });
                        return;
                    }
                }

                // Persist the new message in MongoDB
                const newMessage = new Message({
                    chatId,
                    senderId: userId,
                    content,
                    type,
                    metadata,
                    clientMessageId,
                });
                await newMessage.save();

                // Update the Chat document with lastMessage preview and lastUpdated timestamp
                // (Note: We intentionally avoid storing an unbounded array of message IDs inside Chat)
                chat.lastUpdated = new Date();
                chat.lastMessage = {
                    content: type === "text" ? content : `[${type}]`,
                    senderId: new mongoose.Types.ObjectId(userId),
                    timestamp: newMessage.timestamp || new Date(),
                };
                await chat.save();

                // Broadcast the new message to all connected clients in this chat room
                io?.to(chatId).emit("messageReceived", newMessage);

                // ACKNOWLEDGEMENT (ACK):
                // Tell the sender that the server successfully accepted and saved their message
                if (callback) {
                    callback({ status: "ok", data: newMessage });
                }
            } catch (err: any) {
                // RACE CONDITION HANDLING:
                // If two identical requests hit the server at the exact same millisecond,
                // MongoDB's unique compound index catches it with error code 11000 (duplicate key).
                // Instead of failing with a 500 error, we fetch and return the already saved message.
                if (err.code === 11000 && data.clientMessageId) {
                    const existing = await Message.findOne({
                        chatId: data.chatId,
                        clientMessageId: data.clientMessageId,
                    });
                    if (existing && callback) {
                        callback({ status: "ok", data: existing, duplicate: true });
                        return;
                    }
                }
                console.error("[Socket] sendMessage error:", err);
                if (callback) callback({ status: "error", message: "Failed to process message" });
            }
        });

        // ---------------------------------------------------------------------
        // EVENT: disconnect
        // Logs when a socket connection closes (e.g., user closed tab or lost connection)
        // ---------------------------------------------------------------------
        socket.on("disconnect", () => {
            console.log(`[Socket] User disconnected: ${userId} (socket ${socket.id})`);
        });
    });

    console.log("Socket.IO initialized with handshake authentication");
};

// =========================================================================
// HELPER: getIO
// Allows external controllers (like messageController.ts) to broadcast socket events
// without having to re-instantiate or pass the server around.
// =========================================================================
export const getIO = (): Server => {
    if (!io) {
        throw new Error("Socket.IO instance is not initialized");
    }
    return io;
};
