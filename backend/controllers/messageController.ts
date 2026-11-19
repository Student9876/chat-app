import { Request, Response } from "express";
import Message from "../models/Message";
import Chat from "../models/Chat";

// Send a new message
import mongoose from "mongoose";
export const sendMessage = async (req: Request, res: Response): Promise<void> => {
    try {
        const { chatId, senderId, content, type, metadata, clientMessageId } = req.body;
        console.log("Sending message:", content, "from:", senderId, "to chat:", chatId, "clientMessageId:", clientMessageId);
        
        // Validate senderId
        if (!mongoose.Types.ObjectId.isValid(senderId)) {
            res.status(400).json({ message: "Invalid senderId" });
            return;
        }

        // Validate chat existence
        const chat = await Chat.findById(chatId);
        if (!chat) {
            res.status(404).json({ message: "Chat not found" });
            return;
        }

        // Idempotency check: if clientMessageId is sent, check for existing message
        if (clientMessageId) {
            const existingMessage = await Message.findOne({ chatId, clientMessageId });
            if (existingMessage) {
                console.log("Idempotent hit: returning existing message", existingMessage._id);
                res.status(200).json(existingMessage);
                return;
            }
        }

        // Create and save the message
        const newMessage = new Message({
            chatId,
            senderId,
            content,
            type,
            metadata,
            clientMessageId,
        });

        await newMessage.save();

        // Update Chat lastUpdated and lastMessage preview without storing unbounded message arrays
        chat.lastUpdated = new Date();
        chat.lastMessage = {
            content: type === "text" ? content : `[${type}]`,
            senderId: new mongoose.Types.ObjectId(senderId),
            timestamp: newMessage.timestamp || new Date(),
        };
        await chat.save();
        
        res.status(201).json(newMessage);

    } catch (error: any) {
        // Handle concurrent duplicate key race condition (MongoDB error code 11000)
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

        res.status(201).json(newMessage);
    } catch (error) {
        console.error("Error saving image message:", error);
        res.status(500).json({ message: "Error saving image message", error });
    }
};