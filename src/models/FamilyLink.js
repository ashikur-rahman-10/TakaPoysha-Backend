const mongoose = require("mongoose");

// Two users who share money. "from" sent the invite, "to" accepted it.
// Money of one side that the other side holds is counted from the entries (see utils/family.js).
const oid = { type: mongoose.Schema.Types.ObjectId };
const familyLinkSchema = new mongoose.Schema(
    {
        fromUser: { ...oid, ref: "User", required: true },
        toEmail: { type: String, required: true, trim: true, lowercase: true },
        toUser: { ...oid, ref: "User" },
        status: { type: String, enum: ["pending", "active", "ended"], default: "pending" },
        // in the books of each side: the account "money my member holds", and the cash-in source "money from my member"
        fromAccountId: oid,
        toAccountId: oid,
        fromSourceId: oid,
        toSourceId: oid,
    },
    { timestamps: true }
);

familyLinkSchema.index({ fromUser: 1 });
familyLinkSchema.index({ toUser: 1 });
familyLinkSchema.index({ toEmail: 1, status: 1 });

module.exports = mongoose.model("FamilyLink", familyLinkSchema);
