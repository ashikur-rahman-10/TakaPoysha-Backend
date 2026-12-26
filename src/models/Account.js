const mongoose = require("mongoose");

// An extra place where money is kept (bKash, Nagad, a second bank, a card ...).
// The main Wallet and Bank are NOT accounts: they stay exactly as they were.
// Balance of an account = openingBalance + entries that name it (income / cash in / loans in, - expense / loans out) +/- transfers.
const accountSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        name: { type: String, required: true, trim: true, maxlength: 60 },
        names: {
            en: { type: String, trim: true, default: "", maxlength: 60 },
            bn: { type: String, trim: true, default: "", maxlength: 60 },
        },
        kind: { type: String, enum: ["mobile", "bank", "cash", "card", "other", "family"], default: "mobile" },
        color: { type: String, default: "#7F7F7F" },
        openingBalance: { type: Number, default: 0 }, // balance before the first entry of this account
        order: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
    },
    { timestamps: true }
);

accountSchema.index({ userId: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("Account", accountSchema);
