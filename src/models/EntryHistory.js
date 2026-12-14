const mongoose = require("mongoose");

// Who changed what and when. Kept for one year (TTL index on `at`).
const historySchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    entryId: { type: mongoose.Schema.Types.ObjectId, required: true },
    action: { type: String, enum: ["create", "update", "delete", "restore", "bulk", "recurring"], required: true },
    summary: { type: String, default: "", maxlength: 300 }, // short text for create / delete (amount, description)
    changes: [{ _id: false, field: String, from: mongoose.Schema.Types.Mixed, to: mongoose.Schema.Types.Mixed }],
    at: { type: Date, default: Date.now },
});

historySchema.index({ userId: 1, entryId: 1, at: -1 });
historySchema.index({ userId: 1, at: -1 });
historySchema.index({ at: 1 }, { expireAfterSeconds: 365 * 24 * 3600 });

module.exports = mongoose.model("EntryHistory", historySchema);
