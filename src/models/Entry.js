const mongoose = require("mongoose");

const entrySchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        // expense    = money spent from the wallet
        // income     = salary / bonus / incentive / other income
        // deposit = money put from the wallet into the bank (a transfer, NOT income)
        // withdrawal = money taken from the bank into the wallet (a transfer, NOT income)
        // inflow     = other cash in (family support, loan, savings): not income
        // Loans (never income, never an expense), always with a person:
        //   lend      = I gave money to someone          (wallet goes down)
        //   repay_in  = someone paid me back             (wallet goes up)
        //   borrow    = I took money from someone        (wallet goes up)
        //   repay_out = I paid someone back              (wallet goes down)
        type: { type: String, enum: ["expense", "income", "withdrawal", "deposit", "transfer", "inflow", "lend", "repay_in", "borrow", "repay_out"], required: true },
        dateKey: { type: String, required: true }, // "2026-11-25"
        categoryId: { type: mongoose.Schema.Types.ObjectId, ref: "Category" }, // expense
        sourceId: { type: mongoose.Schema.Types.ObjectId, ref: "IncomeSource" }, // income / inflow
        // extra account (bKash, second bank ...): the money of this entry goes to / comes from it instead of the main Wallet / Bank
        accountId: { type: mongoose.Schema.Types.ObjectId, ref: "Account" },
        // expense paid straight from the main bank (card, online payment): the bank goes down, not the wallet
        fromBank: { type: Boolean, default: undefined },
        // transfer = money moved between places: "wallet", "bank" or an Account id (never wallet <-> bank: use withdrawal / deposit)
        fromAccount: { type: String, default: undefined },
        toAccount: { type: String, default: undefined },
        // money shared with a family member (see utils/family.js)
        familyLinkId: { type: mongoose.Schema.Types.ObjectId, ref: "FamilyLink" },
        familyKind: { type: String, enum: ["give", "spend", "return"] },
        familyGroup: { type: String },
        familyOwnerId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        person: { type: String, trim: true, default: "", maxlength: 80 }, // loans only
        description: { type: String, trim: true, default: "", maxlength: 200 },
        amount: { type: Number, required: true },
        note: { type: String, trim: true, default: "" },
        tags: { type: [String], default: [] },
        paymentMethod: { type: String, default: "", maxlength: 40 },
        recurringId: { type: mongoose.Schema.Types.ObjectId, ref: "RecurringEntry" }, // set when a recurring rule created it
        deletedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

entrySchema.index({ userId: 1, dateKey: 1 });
entrySchema.index({ familyGroup: 1 }, { sparse: true });
entrySchema.index({ userId: 1, categoryId: 1 });
entrySchema.index({ userId: 1, sourceId: 1 });
entrySchema.index({ userId: 1, type: 1, dateKey: 1 });
// a recurring rule can create only one entry per date
entrySchema.index({ userId: 1, recurringId: 1, dateKey: 1 }, { unique: true, partialFilterExpression: { recurringId: { $exists: true } } });

module.exports = mongoose.model("Entry", entrySchema);
