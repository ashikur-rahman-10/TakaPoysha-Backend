const RecurringEntry = require("../models/RecurringEntry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const asyncHandler = require("../utils/asyncHandler");
const { isObjectId } = require("../utils/helpers");
const { runRecurring } = require("../utils/recurring");

const TYPES = ["expense", "income", "withdrawal", "inflow"];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const bad = (res, message) => res.status(400).json({ success: false, message });

// Validates the body. Returns { error } or { data } with only the fields that may be saved.
const clean = async (userId, body, current = {}) => {
    const type = body.type !== undefined ? body.type : current.type;
    if (!TYPES.includes(type)) return { error: "Invalid type" };
    const data = { type };

    if (body.amount !== undefined || !current.amount) {
        const amount = Number(body.amount);
        if (!Number.isFinite(amount) || amount === 0) return { error: "Amount must be a number" };
        data.amount = amount;
    }
    if (body.description !== undefined) data.description = String(body.description).trim().slice(0, 200);
    if (body.dayOfMonth !== undefined) {
        const day = parseInt(body.dayOfMonth, 10);
        if (!(day >= 1 && day <= 31)) return { error: "Day must be 1 to 31" };
        data.dayOfMonth = day;
    }
    if (body.startMonth !== undefined || !current.startMonth) {
        if (!MONTH_RE.test(body.startMonth || "")) return { error: "Start month must look like 2026-12" };
        data.startMonth = body.startMonth;
    }
    if (body.endMonth !== undefined) {
        if (body.endMonth && !MONTH_RE.test(body.endMonth)) return { error: "End month must look like 2026-12" };
        data.endMonth = body.endMonth || "";
    }
    const start = data.startMonth || current.startMonth;
    const end = data.endMonth !== undefined ? data.endMonth : current.endMonth;
    if (end && end < start) return { error: "End month is before start month" };
    if (body.isActive !== undefined) data.isActive = !!body.isActive;

    if (type === "expense") {
        const id = body.categoryId !== undefined ? body.categoryId : current.categoryId;
        if (!isObjectId(String(id || "")) || !(await Category.exists({ _id: id, userId }))) return { error: "Category required" };
        data.categoryId = id;
        data.sourceId = undefined;
    } else if (type === "income" || type === "inflow") {
        const id = body.sourceId !== undefined ? body.sourceId : current.sourceId;
        if (!isObjectId(String(id || "")) || !(await IncomeSource.exists({ _id: id, userId, kind: type }))) return { error: "Source required" };
        data.sourceId = id;
        data.categoryId = undefined;
    } else {
        data.categoryId = undefined;
        data.sourceId = undefined;
    }
    return { data };
};

const list = asyncHandler(async (req, res) => {
    const items = await RecurringEntry.find({ userId: req.user._id }).sort({ createdAt: 1 }).lean();
    res.json({ success: true, data: items });
});

const create = asyncHandler(async (req, res) => {
    const { error, data } = await clean(req.user._id, req.body || {});
    if (error) return bad(res, error);
    const count = await RecurringEntry.countDocuments({ userId: req.user._id });
    if (count >= 100) return bad(res, "Too many recurring entries (max 100)");
    const item = await RecurringEntry.create({ ...data, userId: req.user._id });
    const created = await runRecurring(req.user._id); // a rule that starts this month (or earlier) creates its entries now
    res.status(201).json({ success: true, data: { item, created } });
});

const update = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const item = await RecurringEntry.findOne({ _id: req.params.id, userId: req.user._id });
    if (!item) return res.status(404).json({ success: false, message: "Recurring entry not found" });
    const { error, data } = await clean(req.user._id, req.body || {}, item.toObject());
    if (error) return bad(res, error);
    item.set(data);
    await item.save();
    const created = await runRecurring(req.user._id);
    res.json({ success: true, data: { item, created } });
});

// Deleting a rule never deletes the entries it already created.
const remove = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const result = await RecurringEntry.deleteOne({ _id: req.params.id, userId: req.user._id });
    if (!result.deletedCount) return res.status(404).json({ success: false, message: "Recurring entry not found" });
    res.json({ success: true, data: { deleted: true } });
});

const run = asyncHandler(async (req, res) => {
    const created = await runRecurring(req.user._id);
    res.json({ success: true, data: { created } });
});

module.exports = { list, create, update, remove, run };
