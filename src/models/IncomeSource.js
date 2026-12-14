const mongoose = require("mongoose");

const incomeSourceSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        name: { type: String, required: true, trim: true, maxlength: 60 },
        names: {
            en: { type: String, trim: true, default: "", maxlength: 60 },
            bn: { type: String, trim: true, default: "", maxlength: 60 },
        },
        // income  = salary, bonus, incentive, other income (counted as income)
        // inflow  = family support, loan, savings withdrawal (money comes in, but it is NOT income)
        kind: { type: String, enum: ["income", "inflow"], default: "income" },
        receivedIn: { type: String, enum: ["bank", "wallet"], default: "bank" }, // where an income lands
        color: { type: String, default: "#7F7F7F" },
        group: { type: String, enum: ["earned", "family", "savings", "loan", "other"], default: "other" },
        countsAsIncome: { type: Boolean, default: true }, // old field, kept for old data
        addsToWallet: { type: Boolean, default: true }, // old field, kept for old data
        order: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
    },
    { timestamps: true }
);

incomeSourceSchema.index({ userId: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("IncomeSource", incomeSourceSchema);
