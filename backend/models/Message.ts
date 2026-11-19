import mongoose from "mongoose";

const messageSchema = new mongoose.Schema({
    chatId: { type: mongoose.Schema.Types.ObjectId, ref: "Chat", required: true },
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    clientMessageId: { type: String, required: false }, // Client-generated idempotency key
    type: { type: String, enum: ["text", "image", "file", "voice"], required: true },
    content: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    metadata: {
        fileName: String,  // For files
        audioUrl: String,  // For voice messages
        imageUrl: String,  // For images
    },
});

// Compound index for optimizing paginated message queries.
// Speeds up queries filtering by chatId and sorting by timestamp descending (newest first).
messageSchema.index({ chatId: 1, timestamp: -1 });

// Unique compound index for idempotency:
// Guarantees zero duplicate messages if a client retries or network double-sends.
messageSchema.index({ chatId: 1, clientMessageId: 1 }, { unique: true, sparse: true });

const Message = mongoose.model("Message", messageSchema);

export default Message;
