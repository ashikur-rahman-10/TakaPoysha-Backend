const mongoose = require("mongoose");

// Extra information for one month: adjustment (carry-over difference), salary, cash count.
const monthlyRecordSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        monthKey: { type: String, required: true }, // "2026-11"
        adjustment: {
            amount: { type: Number, default: 0 },
            note: { type: String, default: "", maxlength: 200 },
        },
        // difference between the app's bank balance and the real bank statement (can be + or -)
        bankAdjustment: {
            amount: { type: Number, default: 0 },
            note: { type: String, default: "", maxlength: 200 },
        },
        salary: { type: Number, default: 0, min: 0 },
        cashCount: {
            notes: { type: mongoose.Schema.Types.Mixed, default: {} }, // { "1000": 2, "500": 1 }
            coins: { type: Number, default: 0, min: 0 },
        },
    },
    { timestamps: true }
);

monthlyRecordSchema.index({ userId: 1, monthKey: 1 }, { unique: true });

module.exports = mongoose.model("MonthlyRecord", monthlyRecordSchema);
