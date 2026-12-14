const mongoose = require("mongoose");

// A rule that creates one entry every month (rent, internet bill ...).
// Entries are created lazily by utils/recurring.js (no cron needed, works on Vercel).
const recurringSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        type: { type: String, enum: ["expense", "income", "withdrawal", "inflow"], required: true },
        categoryId: { type: mongoose.Schema.Types.ObjectId, ref: "Category" },
        sourceId: { type: mongoose.Schema.Types.ObjectId, ref: "IncomeSource" },
        description: { type: String, trim: true, default: "", maxlength: 200 },
        amount: { type: Number, required: true },
        dayOfMonth: { type: Number, default: 1, min: 1, max: 31 }, // 31 = last day of short months too
        startMonth: { type: String, required: true }, // "2026-12"
        endMonth: { type: String, default: "" }, // "" = no end
        isActive: { type: Boolean, default: true },
        lastDateKey: { type: String, default: "" }, // last date an entry was created for
    },
    { timestamps: true }
);

recurringSchema.index({ userId: 1, isActive: 1 });

module.exports = mongoose.model("RecurringEntry", recurringSchema);
