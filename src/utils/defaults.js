const Settings = require("../models/Settings");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");

const CATEGORIES = [
    { en: "Transport", bn: "যাতায়াত", color: "#FFC000", isFocus: true },
    { en: "Rent", bn: "বাসা ভাড়া", color: "#7030A0" },
    { en: "Internet & Mobile", bn: "ইন্টারনেট ও মোবাইল", color: "#2F5597" },
    { en: "Grocery", bn: "বাজার", color: "#00A896" },
    { en: "Eating Out & Snacks", bn: "বাইরে খাওয়া ও নাস্তা", color: "#ED7D31" },
    { en: "Medical", bn: "চিকিৎসা", color: "#FF66B2" },
    { en: "Family & Baby", bn: "পরিবার ও শিশু", color: "#9DC3E6" },
    { en: "Household & Personal", bn: "ঘর ও ব্যক্তিগত", color: "#A5754A" },
    { en: "Charity & Gifts", bn: "দান ও উপহার", color: "#BFBF00" },
    { en: "Pet", bn: "পোষা প্রাণী", color: "#7F7F7F" },
    { en: "Other", bn: "অন্যান্য", color: "#BFBFBF" },
];

// kind "income": counted as income. kind "inflow": other cash in, NOT income.
const SOURCES = [
    { en: "Salary", bn: "বেতন", kind: "income", group: "earned", receivedIn: "bank", color: "#00803C" },
    { en: "Bonus", bn: "বোনাস", kind: "income", group: "earned", receivedIn: "bank", color: "#4CAF50" },
    { en: "Incentive", bn: "ইনসেনটিভ", kind: "income", group: "earned", receivedIn: "bank", color: "#8BC34A" },
    { en: "Other income", bn: "অন্যান্য আয়", kind: "income", group: "other", receivedIn: "wallet", color: "#26A69A" },
    { en: "Family support", bn: "পরিবার থেকে প্রাপ্ত", kind: "inflow", group: "family", receivedIn: "wallet", color: "#2E75B6" },
    { en: "Savings withdrawal", bn: "সঞ্চয় থেকে", kind: "inflow", group: "savings", receivedIn: "wallet", color: "#BF8F00" },
    { en: "Loan received", bn: "ঋণ হিসেবে প্রাপ্ত", kind: "inflow", group: "loan", receivedIn: "wallet", color: "#C00000" },
    { en: "Other cash in", bn: "অন্যান্য ক্যাশ ইন", kind: "inflow", group: "other", receivedIn: "wallet", color: "#7F7F7F" },
];

// Names used by the first version, so old accounts can be upgraded to English + Bangla names
const OLD_SOURCE_NAMES = {
    salary: { en: "Salary", bn: "বেতন" },
    "incentive/bonus": { en: "Incentive/Bonus", bn: "ইনসেনটিভ/বোনাস" },
    family: { en: "Family", bn: "পরিবার" },
    savings: { en: "Savings", bn: "সঞ্চয়" },
    loan: { en: "Loan", bn: "ঋণ" },
    other: { en: "Other", bn: "অন্যান্য" },
};

// Creates settings + default categories + income sources for a brand new user.
// Names are stored in both languages, so the lists follow the language switch.
const createDefaultsForUser = async (userId, lang = "en") => {
    await Settings.create({
        userId,
        language: lang === "bn" ? "bn" : "en",
        openingBalance: { amount: 0, date: `${new Date().getFullYear()}-01-01` },
    });
    await Category.insertMany(
        CATEGORIES.map((c, i) => ({ userId, name: c.en, names: { en: c.en, bn: c.bn }, color: c.color, isFocus: !!c.isFocus, order: i }))
    );
    await IncomeSource.insertMany(
        SOURCES.map((s, i) => ({
            userId,
            name: s.en,
            names: { en: s.en, bn: s.bn },
            color: s.color,
            kind: s.kind,
            group: s.group,
            receivedIn: s.receivedIn,
            countsAsIncome: s.kind === "income",
            order: i,
        }))
    );
};

module.exports = { createDefaultsForUser, CATEGORIES, SOURCES, OLD_SOURCE_NAMES };
