const EntryHistory = require("../models/EntryHistory");

const FIELDS = ["type", "dateKey", "categoryId", "sourceId", "person", "description", "amount", "note", "tags", "paymentMethod", "accountId", "fromBank", "fromAccount", "toAccount"];

const norm = (v) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return v;
    if (Array.isArray(v)) return v.join(", ");
    return String(v);
};

// plain copy of the fields we track
const snapshot = (entry) => Object.fromEntries(FIELDS.map((f) => [f, norm(entry[f])]));

// [{ field, from, to }] for every field that is different
const diff = (before, after) => FIELDS.filter((f) => before[f] !== after[f]).map((f) => ({ field: f, from: before[f], to: after[f] }));

const describe = (e) => `${e.type} ${e.amount}${e.description ? ` - ${e.description}` : ""}${e.person ? ` (${e.person})` : ""} ${e.dateKey}`.slice(0, 300);

// History must never break the real action, so errors are only printed.
const log = async (docs) => {
    try {
        const list = (Array.isArray(docs) ? docs : [docs]).filter(Boolean);
        if (list.length) await EntryHistory.insertMany(list, { ordered: false });
    } catch (err) {
        console.error("history log failed:", err.message);
    }
};

module.exports = { snapshot, diff, describe, log };
