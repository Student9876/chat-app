import { Request, Response } from "express";
import mongoose from "mongoose";
import Message from "../models/Message";
import Chat from "../models/Chat";
import { getIO } from "../utils/socket";

// =============================================================================
// CONTROLLER: sendMessage (HTTP POST /api/messages/send)
// Handles saving a new message, enforcing idempotency, updating chat metadata,
// and triggering real-time server-side WebSocket broadcasts.
// =============================================================================
export const sendMessage = async (req: Request, res: Response): Promise<void> => {
    try {
        const { chatId, senderId, content, type, metadata, clientMessageId } = req.body;
        console.log("Sending message:", content, "from:", senderId, "to chat:", chatId, "clientMessageId:", clientMessageId);
        
        // 1. VALIDATION: Check that senderId is a valid MongoDB ObjectId
        if (!mongoose.Types.ObjectId.isValid(senderId)) {
            res.status(400).json({ message: "Invalid senderId" });
            return;
        }

        // 2. EXISTENCE CHECK: Ensure the target chat exists in the database
        const chat = await Chat.findById(chatId);
        if (!chat) {
            res.status(404).json({ message: "Chat not found" });
            return;
        }

        // 3. IDEMPOTENCY CHECK:
        // If the client sent a clientMessageId (a unique client-generated UUID),
        // we check if this message was already successfully written to the database.
        // If found, this is a retry (e.g. user clicked send twice or network re-sent).
        // We return the existing message with HTTP 200 OK instead of creating a duplicate!
        if (clientMessageId) {
            const existingMessage = await Message.findOne({ chatId, clientMessageId });
            if (existingMessage) {
                console.log("Idempotent hit: returning existing message", existingMessage._id);
                res.status(200).json(existingMessage);
                return;
            }
        }

        // 4. CREATE & PERSIST: Instantiate and save the new message document
        const newMessage = new Message({
            chatId,
            senderId,
            content,
            type,
            metadata,
            clientMessageId,
        });

        await newMessage.save();

        // 5. UPDATE CHAT METADATA:
        // Update lastUpdated and a small preview of lastMessage for the sidebar.
        // ARCHITECTURE NOTE: We intentionally do NOT push newMessage._id into an array inside Chat.
        // In MongoDB, unbounded arrays cause documents to continuously grow on disk, leading to
        // memory fragmentation and eventually crashing into MongoDB's 16MB document size limit.
        chat.lastUpdated = new Date();
        chat.lastMessage = {
            content: type === "text" ? content : `[${type}]`,
            senderId: new mongoose.Types.ObjectId(senderId),
            timestamp: newMessage.timestamp || new Date(),
        };
        await chat.save();

        // 6. REAL-TIME BROADCAST:
        // Instead of relying on the client to re-broadcast via socket, the server
        // immediately broadcasts the new message to all connected clients in the room.
        try {
            const io = getIO();
            io.to(chatId).emit("messageReceived", newMessage);
        } catch (ioErr) {
            console.warn("[Socket] Real-time broadcast skipped:", ioErr);
        }
        
        res.status(201).json(newMessage);

    } catch (error: any) {
        // CONCURRENCY RACE CONDITION (MongoDB error code 11000):
        // If two identical requests hit the server at the exact same millisecond,
        // our unique compound index on (chatId, clientMessageId) blocks the second one with error 11000.
        // Instead of returning a 500 error to the client, we fetch and return the already saved message.
        if (error.code === 11000 && req.body.clientMessageId) {
            const existingMessage = await Message.findOne({
                chatId: req.body.chatId,
                clientMessageId: req.body.clientMessageId,
            });
            if (existingMessage) {
                res.status(200).json(existingMessage);
                return;
            }
        }
        console.error("Error sending message:", error);
        res.status(500).json({ message: "Failed to send message" });
    }
};


// Get all messages for a specific chat (paginated using cursor-based pagination)
export const getMessages = async (req: Request, res: Response): Promise<void> => {
    try {
        const { chatId } = req.params;
        // limit: number of messages per page (defaults to 20)
        // before: ISO string timestamp representing the cursor to load messages older than this point
        const { limit = "20", before } = req.query;
        console.log(`Fetching messages for chat: ${chatId}, limit: ${limit}, before: ${before}`);

        const parsedLimit = parseInt(limit as string, 10) || 20;

        const query: any = { chatId };
        if (before) {
            // Only fetch messages sent BEFORE the cursor timestamp to retrieve historical chats
            query.timestamp = { $lt: new Date(before as string) };
        }

        // Fetch newest messages first and apply limit
        // Sorting by timestamp desc (-1) fetches the most recent historical messages.
        const messages = await Message.find(query)
            .sort({ timestamp: -1 })
            .limit(parsedLimit);

        // Reverse the array to send them in chronological (oldest to newest) order to the frontend
        messages.reverse();

        res.status(200).json(messages);
    } catch (error) {
        console.error("Error fetching messages:", error);
        res.status(500).json({ message: "Failed to fetch messages" });
    }
};


export const saveImageMessage = async (req: Request, res: Response): Promise<void> => {
    try {
        const { chatId, senderId } = req.body;
        const { fileUrl } = req.body; // This is returned by `uploadImage`

        if (!chatId || !senderId || !fileUrl) {
            res.status(400).json({ message: "chatId, senderId, and fileUrl are required" });
            return;
        }

        const newMessage = await Message.create({
            chatId,
            senderId,
            content: fileUrl,
            type: "image",
        });

        try {
            const io = getIO();
            io.to(chatId).emit("messageReceived", newMessage);
        } catch (ioErr) {
            console.warn("[Socket] Real-time broadcast skipped:", ioErr);
        }

        res.status(201).json(newMessage);
    } catch (error) {
        console.error("Error saving image message:", error);
        res.status(500).json({ message: "Error saving image message", error });
    }
};