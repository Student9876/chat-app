import mongoose from "mongoose";

// =============================================================================
// MESSAGE MODEL
// Represents an individual message within a chat room.
// =============================================================================
const messageSchema = new mongoose.Schema({
    chatId: { type: mongoose.Schema.Types.ObjectId, ref: "Chat", required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    
    // Client-generated UUID (Idempotency Key).
    // Sent by the frontend to guarantee that accidental double-clicks or
    // network retries cannot insert duplicate messages into the database.
    clientMessageId: { type: String, required: false },
    
    type: { type: String, enum: ["text", "image", "file", "voice"], required: true },
    content: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    metadata: {
        fileName: String,  // For files
        audioUrl: String,  // For voice messages
        imageUrl: String,  // For images
    },
});

// =============================================================================
// DATABASE INDEXES
// =============================================================================

// 1. Compound Index for Cursor-Based Pagination:
// Speeds up historical message queries filtering by `chatId` and sorting by `timestamp` descending.
// Without this, MongoDB performs an in-memory SORT stage which is slow for large chats.
messageSchema.index({ chatId: 1, timestamp: -1 });

// 2. Unique Compound Index for Idempotency:
// Enforces that within the same chat, no two documents can have the identical `clientMessageId`.
// `sparse: true` allows older messages created before this feature was introduced (which have null clientMessageId)
// to coexist without triggering unique constraint violations.
messageSchema.index({ chatId: 1, clientMessageId: 1 }, { unique: true, sparse: true });

const Message = mongoose.model("Message", messageSchema);

export default Message;
