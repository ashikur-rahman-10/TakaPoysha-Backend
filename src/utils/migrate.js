const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Entry = require("../models/Entry");
const { CATEGORIES, SOURCES, OLD_SOURCE_NAMES } = require("./defaults");

const low = (s) => String(s || "").trim().toLowerCase();

// Upgrades accounts created by the first version (safe to run many times):
//  1. default categories / sources get both an English and a Bangla name
//  2. every source gets a kind: "income" or "inflow" (other cash in, not income)
//  3. old "income" entries of an inflow source become "inflow" entries
const migrateUser = async (userId) => {
    // 1. category names
    const cats = await Category.find({ userId, "names.en": { $in: [null, ""] }, "names.bn": { $in: [null, ""] } }).lean();
    for (const c of cats) {
        const match = CATEGORIES.find((d) => low(d.en) === low(c.name) || low(d.bn) === low(c.name));
        if (match) await Category.updateOne({ _id: c._id }, { $set: { names: { en: match.en, bn: match.bn } } });
    }

    // 2. source kind + names
    const sources = await IncomeSource.find({ userId, kind: { $exists: false } }).lean();
    const inflowIds = [];
    for (const s of sources) {
        const kind = s.countsAsIncome === false ? "inflow" : "income";
        const set = { kind, receivedIn: kind === "income" ? "bank" : "wallet" };
        const old = OLD_SOURCE_NAMES[low(s.name)] || SOURCES.map((d) => ({ en: d.en, bn: d.bn })).find((d) => low(d.en) === low(s.name) || low(d.bn) === low(s.name));
        const oldBn = Object.values(OLD_SOURCE_NAMES).find((d) => low(d.bn) === low(s.name));
        const pair = old || oldBn;
        if (pair && !s.names?.en && !s.names?.bn) set.names = { en: pair.en, bn: pair.bn };
        await IncomeSource.updateOne({ _id: s._id }, { $set: set });
        if (kind === "inflow") inflowIds.push(s._id);
    }

    // 3. entries
    if (inflowIds.length) await Entry.updateMany({ userId, type: "income", sourceId: { $in: inflowIds } }, { $set: { type: "inflow" } });
};

module.exports = migrateUser;
