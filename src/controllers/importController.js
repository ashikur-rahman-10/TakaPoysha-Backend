const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const MonthlyRecord = require("../models/MonthlyRecord");
const Settings = require("../models/Settings");
const asyncHandler = require("../utils/asyncHandler");
const { isObjectId, isValidDateKey } = require("../utils/helpers");
const { MONTH_RE } = require("./reportController");

const MAX_ENTRIES = 5000;

// POST /api/import
// { entries: [{ type, dateKey, categoryId | sourceId, description, amount }],
//   months: [{ monthKey, adjustment: { amount, note } }],
//   openingBalance: { amount, date } | null }
// The browser reads the Excel file; this endpoint validates and saves. Entries that already exist
// (same date, type, amount, description, category/source) are skipped, so importing twice is safe.
const importData = asyncHandler(async (req, res) => {
    const { entries, months = [], openingBalance = null } = req.body || {};
    if (!Array.isArray(entries) || entries.length === 0) return res.status(400).json({ success: false, message: "No entries to import" });
    if (entries.length > MAX_ENTRIES) return res.status(400).json({ success: false, message: `Too many entries (max ${MAX_ENTRIES})` });

    const userId = req.user._id;
    const [cats, srcs] = await Promise.all([Category.find({ userId }).select("_id").lean(), IncomeSource.find({ userId }).select("_id kind").lean()]);
    const catIds = new Set(cats.map((c) => String(c._id)));
    const srcIdsByKind = { income: new Set(), inflow: new Set() };
    srcs.forEach((s) => srcIdsByKind[s.kind || "income"].add(String(s._id)));

    const docs = [];
    for (let i = 0; i < entries.length; i += 1) {
        const e = entries[i];
        const amount = Number(e.amount);
        if (!["expense", "income", "withdrawal", "deposit", "inflow", "lend", "repay_in", "borrow", "repay_out"].includes(e.type)) return res.status(400).json({ success: false, message: `Entry ${i + 1}: invalid type` });
        const isLoan = ["lend", "repay_in", "borrow", "repay_out"].includes(e.type);
        if (isLoan && !String(e.person || "").trim()) return res.status(400).json({ success: false, message: `Entry ${i + 1}: person required` });
        const refField = e.type === "expense" ? "categoryId" : e.type === "withdrawal" || e.type === "deposit" || isLoan ? null : "sourceId";
        const ref = refField ? e[refField] : null;
        if (!isValidDateKey(e.dateKey)) return res.status(400).json({ success: false, message: `Entry ${i + 1}: invalid date` });
        if (!Number.isFinite(amount) || amount === 0) {
            return res.status(400).json({ success: false, message: `Entry ${i + 1}: invalid amount (${e.type}, ${e.dateKey}, "${e.description || ""}", ${e.amount})` });
        }
        if (refField) {
            const valid = e.type === "expense" ? catIds : srcIdsByKind[e.type];
            if (!isObjectId(ref) || !valid.has(String(ref))) {
                return res.status(400).json({ success: false, message: `Entry ${i + 1}: ${refField === "categoryId" ? "category" : "source"} not found` });
            }
        }
        const doc = { userId, type: e.type, dateKey: e.dateKey, description: String(e.description || "").trim().slice(0, 200), amount };
        if (refField) doc[refField] = ref;
        if (isLoan) doc.person = String(e.person).trim().replace(/\s+/g, " ").slice(0, 80);
        docs.push(doc);
    }

    // skip entries that already exist (counted, so two identical lines in the file are both kept)
    const dates = docs.map((d) => d.dateKey).sort();
    const existing = await Entry.find({ userId, deletedAt: null, dateKey: { $gte: dates[0], $lte: dates[dates.length - 1] } })
        .select("type dateKey categoryId sourceId description amount person")
        .lean();
    const keyOf = (d) => [d.type, d.dateKey, d.amount, (d.description || "").toLowerCase(), String(d.categoryId || d.sourceId || ""), (d.person || "").toLowerCase()].join("|");
    const seen = {};
    existing.forEach((d) => {
        const k = keyOf(d);
        seen[k] = (seen[k] || 0) + 1;
    });
    const toInsert = [];
    let skipped = 0;
    docs.forEach((d) => {
        const k = keyOf(d);
        if (seen[k] > 0) {
            seen[k] -= 1;
            skipped += 1;
        } else toInsert.push(d);
    });
    if (toInsert.length) await Entry.insertMany(toInsert, { ordered: false });

    // month adjustments
    const ops = [];
    (Array.isArray(months) ? months : []).forEach((m) => {
        const amount = Number(m?.adjustment?.amount);
        if (!MONTH_RE.test(m?.monthKey || "") || !Number.isFinite(amount)) return;
        ops.push({
            updateOne: {
                filter: { userId, monthKey: m.monthKey },
                update: { $set: { "adjustment.amount": amount, "adjustment.note": String(m.adjustment.note || "").slice(0, 200) } },
                upsert: true,
            },
        });
    });
    if (ops.length) await MonthlyRecord.bulkWrite(ops);

    // opening balance (wallet cash) and bank
    if (req.body.openingBank && Number.isFinite(Number(req.body.openingBank.amount))) {
        await Settings.updateOne({ userId }, { $set: { "openingBank.amount": Number(req.body.openingBank.amount) } });
    }
    if (openingBalance && Number.isFinite(Number(openingBalance.amount)) && isValidDateKey(openingBalance.date)) {
        await Settings.updateOne({ userId }, { $set: { "openingBalance.amount": Number(openingBalance.amount), "openingBalance.date": openingBalance.date } });
    }

    res.status(201).json({ success: true, data: { inserted: toInsert.length, skipped, adjustments: ops.length } });
});

module.exports = { importData };
