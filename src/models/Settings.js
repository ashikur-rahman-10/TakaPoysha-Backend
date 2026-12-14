const mongoose = require("mongoose");

const settingsSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
        currency: {
            symbol: { type: String, default: "Tk" },
            code: { type: String, default: "BDT" },
            decimals: { type: Number, default: 0, min: 0, max: 4 },
        },
        language: { type: String, enum: ["en", "bn"], default: "en" },
        theme: { type: String, enum: ["light", "dark"], default: "light" },
        timezone: { type: String, default: "Asia/Dhaka" },
        dateFormat: { type: String, default: "DD-MMM-YY" },
        openingBalance: {
            amount: { type: Number, default: 0 }, // cash in the wallet
            date: { type: String, default: "" },
        },
        openingBank: {
            amount: { type: Number, default: 0 }, // money in the bank
        },
        incomeMode: { type: String, enum: ["all_cash_in", "flagged_only"], default: "all_cash_in" },
        refundHandling: { type: String, enum: ["reduce_expense", "count_as_income"], default: "reduce_expense" },
        carryOver: { type: String, enum: ["auto", "manual"], default: "auto" },
        focusCategoryIds: [{ type: mongoose.Schema.Types.ObjectId }],
        salaryTracker: { enabled: { type: Boolean, default: true } },
        cashDenominations: { type: [Number], default: [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1] },
        entryForm: {
            perRowDate: { type: Boolean, default: false },
            keepDate: { type: Boolean, default: false },
        },
        features: {
            multiWallet: { type: Boolean, default: false },
            loanTracker: { type: Boolean, default: false },
            budget: { type: Boolean, default: false },
        },
        extraFields: {
            tags: { type: Boolean, default: false },
            paymentMethod: { type: Boolean, default: false },
        },
        paymentMethods: { type: [String], default: ["Cash", "bKash", "Nagad", "Card", "Bank"] },
        budgetAlertPercent: { type: Number, default: 80, min: 1, max: 100 },
        ui: {
            density: { type: String, enum: ["compact", "comfortable"], default: "compact" },
            digits: { type: String, enum: ["en", "bn"], default: "en" },
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("Settings", settingsSchema);
