import mongoose, { Schema, Document } from "mongoose";

// =============================================================================
// CHAT MODEL
// Represents a conversation channel between two or more users.
//
// DESIGN DECISION:
// Previously, this schema stored an array of all message IDs: `messages: string[]`.
// In MongoDB, continuously pushing to an unbounded array causes the document to grow,
// requiring MongoDB to repeatedly reallocate memory on disk, causing fragmentation,
// slow query performance, and eventually hitting MongoDB's 16MB document size limit.
// We replaced that array with a lightweight `lastMessage` object for sidebar previews.
// Historical messages are queried directly from the `Message` collection by `chatId`.
// =============================================================================

interface IChat extends Document {
    title: Record<string, string>; // User-specific chat title mapping
    participants: string[]; // Array of User ObjectIds participating in this chat
    type: string; // "private" (1-on-1) or "group"
    lastUpdated: Date; // Timestamp of the latest message activity (used for sorting chat list)
    lastMessage?: {
        content: string;
        senderId: mongoose.Types.ObjectId | string;
        timestamp: Date;
    };
}

const ChatSchema: Schema = new Schema(
    {
        title: { type: Object, required: true },
        participants: [
            { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        ],
        type: { type: String, required: true, enum: ["private", "group"] },
        lastUpdated: { type: Date, required: true, default: Date.now },
        // Lightweight preview of the most recent message for the sidebar conversation list
        lastMessage: {
            content: { type: String },
            senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
            timestamp: { type: Date },
        },
    },
    { timestamps: true }
);

export default mongoose.model<IChat>("Chat", ChatSchema);
