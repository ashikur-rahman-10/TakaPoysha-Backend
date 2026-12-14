const mongoose = require("mongoose");

const pick = (obj = {}, keys = []) => {
    const out = {};
    keys.forEach((k) => {
        if (obj[k] !== undefined) out[k] = obj[k];
    });
    return out;
};

const isObjectId = (v) => mongoose.Types.ObjectId.isValid(v) && String(new mongoose.Types.ObjectId(v)) === String(v);

const isValidDateKey = (v) => {
    if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

module.exports = { pick, isObjectId, isValidDateKey, escapeRegex };
