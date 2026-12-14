const MonthlyRecord = require("../models/MonthlyRecord");
const asyncHandler = require("../utils/asyncHandler");
const { MONTH_RE } = require("./reportController");

const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const cleanNotes = (notes) => {
    const out = {};
    Object.keys(notes || {}).forEach((k) => {
        const n = num(notes[k]);
        if (/^\d+(\.\d+)?$/.test(k) && n !== null && n >= 0) out[k] = Math.floor(n);
    });
    return out;
};

// GET /api/months/:monthKey
const get = asyncHandler(async (req, res) => {
    if (!MONTH_RE.test(req.params.monthKey)) return res.status(400).json({ success: false, message: "Invalid month" });
    const record = await MonthlyRecord.findOne({ userId: req.user._id, monthKey: req.params.monthKey }).lean();
    res.json({ success: true, data: record });
});

// PUT /api/months/:monthKey  { adjustment: {amount, note}, bankAdjustment: {amount, note}, salary, cashCount: {notes, coins} }
const put = asyncHandler(async (req, res) => {
    const { monthKey } = req.params;
    if (!MONTH_RE.test(monthKey)) return res.status(400).json({ success: false, message: "Invalid month" });
    const body = req.body || {};
    const set = {};

    if (body.adjustment) {
        const amount = num(body.adjustment.amount ?? 0);
        if (amount === null) return res.status(400).json({ success: false, message: "Adjustment must be a number" });
        set["adjustment.amount"] = amount;
        set["adjustment.note"] = String(body.adjustment.note || "").slice(0, 200);
    }
    if (body.bankAdjustment) {
        const amount = num(body.bankAdjustment.amount ?? 0);
        if (amount === null) return res.status(400).json({ success: false, message: "Bank adjustment must be a number" });
        set["bankAdjustment.amount"] = amount;
        set["bankAdjustment.note"] = String(body.bankAdjustment.note || "").slice(0, 200);
    }
    if (body.salary !== undefined) {
        const salary = num(body.salary);
        if (salary === null || salary < 0) return res.status(400).json({ success: false, message: "Salary must be a number" });
        set.salary = salary;
    }
    if (body.cashCount) {
        if (body.cashCount.notes !== undefined) set["cashCount.notes"] = cleanNotes(body.cashCount.notes);
        if (body.cashCount.coins !== undefined) {
            const coins = num(body.cashCount.coins);
            if (coins === null || coins < 0) return res.status(400).json({ success: false, message: "Coins must be a number" });
            set["cashCount.coins"] = coins;
        }
    }
    if (Object.keys(set).length === 0) return res.status(400).json({ success: false, message: "Nothing to update" });

    const record = await MonthlyRecord.findOneAndUpdate(
        { userId: req.user._id, monthKey },
        { $set: set },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ success: true, data: record });
});

module.exports = { get, put };
