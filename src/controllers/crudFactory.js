const Entry = require("../models/Entry");
const asyncHandler = require("../utils/asyncHandler");
const { pick, isObjectId } = require("../utils/helpers");

// Shared CRUD for Category and IncomeSource (they behave the same way):
// list, create, update, reorder, merge, and a "safe delete" that archives the
// item when entries still use it. Entries link by id, so rename never breaks data.
// names: { en, bn }  -> the main "name" is the English one when given (used for the unique check)
const normalizeNames = (body) => {
    if (body.names && typeof body.names === "object") {
        body.names = { en: String(body.names.en || "").trim().slice(0, 60), bn: String(body.names.bn || "").trim().slice(0, 60) };
        body.name = body.names.en || body.names.bn || String(body.name || "").trim();
    } else if (body.name !== undefined) {
        body.name = String(body.name).trim();
    }
    if (body.receivedIn !== undefined && body.receivedIn !== "bank" && body.receivedIn !== "wallet") body.receivedIn = "wallet";
};

const makeCrud = ({ Model, refField, allowed, label }) => {
    const list = asyncHandler(async (req, res) => {
        const filter = { userId: req.user._id };
        if (req.query.all !== "1") filter.isActive = true;
        const items = await Model.find(filter).sort({ order: 1, createdAt: 1 }).lean();
        res.json({ success: true, data: items });
    });

    const create = asyncHandler(async (req, res) => {
        const body = pick(req.body, allowed);
        normalizeNames(body);
        if (!body.name) {
            return res.status(400).json({ success: false, message: `${label} name is required` });
        }
        const last = await Model.findOne({ userId: req.user._id }).sort({ order: -1 }).lean();
        const item = await Model.create({ ...body, userId: req.user._id, order: last ? last.order + 1 : 0 });
        res.status(201).json({ success: true, data: item });
    });

    const update = asyncHandler(async (req, res) => {
        if (!isObjectId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid id" });
        const body = pick(req.body, allowed);
        normalizeNames(body);
        if (body.name === "") return res.status(400).json({ success: false, message: `${label} name is required` });
        const item = await Model.findOneAndUpdate(
            { _id: req.params.id, userId: req.user._id },
            { $set: body },
            { new: true, runValidators: true }
        );
        if (!item) return res.status(404).json({ success: false, message: `${label} not found` });
        res.json({ success: true, data: item });
    });

    // DELETE /:id            -> deletes if unused, otherwise archives (isActive=false)
    // DELETE /:id?reassignTo=<id> -> moves entries to another item, then deletes
    const remove = asyncHandler(async (req, res) => {
        const { id } = req.params;
        if (!isObjectId(id)) return res.status(400).json({ success: false, message: "Invalid id" });
        const item = await Model.findOne({ _id: id, userId: req.user._id });
        if (!item) return res.status(404).json({ success: false, message: `${label} not found` });

        const used = await Entry.countDocuments({ userId: req.user._id, [refField]: id });
        if (used === 0) {
            await item.deleteOne();
            return res.json({ success: true, data: { deleted: true } });
        }

        const { reassignTo } = req.query;
        if (reassignTo) {
            const target = isObjectId(reassignTo) && (await Model.findOne({ _id: reassignTo, userId: req.user._id }));
            if (!target || String(target._id) === String(id) || (item.kind && target.kind !== item.kind)) {
                return res.status(400).json({ success: false, message: "Invalid reassign target" });
            }
            await Entry.updateMany({ userId: req.user._id, [refField]: id }, { $set: { [refField]: target._id } });
            await item.deleteOne();
            return res.json({ success: true, data: { deleted: true, moved: used } });
        }

        item.isActive = false;
        await item.save();
        res.json({ success: true, data: { archived: true, used } });
    });

    // PUT /reorder  body: { ids: [id1, id2, ...] }
    const reorder = asyncHandler(async (req, res) => {
        const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(isObjectId) : [];
        if (!ids.length) return res.status(400).json({ success: false, message: "ids required" });
        await Model.bulkWrite(
            ids.map((id, index) => ({
                updateOne: { filter: { _id: id, userId: req.user._id }, update: { $set: { order: index } } },
            }))
        );
        res.json({ success: true, data: { count: ids.length } });
    });

    // POST /merge  body: { fromId, toId } - moves entries, removes "from"
    const merge = asyncHandler(async (req, res) => {
        const { fromId, toId } = req.body || {};
        if (!isObjectId(fromId) || !isObjectId(toId) || fromId === toId) {
            return res.status(400).json({ success: false, message: "Invalid fromId / toId" });
        }
        const [from, to] = await Promise.all([
            Model.findOne({ _id: fromId, userId: req.user._id }),
            Model.findOne({ _id: toId, userId: req.user._id }),
        ]);
        if (!from || !to) return res.status(404).json({ success: false, message: `${label} not found` });
        // Income and "other cash in" sources are different things: entries of one kind cannot move to the other
        if (from.kind && from.kind !== to.kind) return res.status(400).json({ success: false, message: "Both must be the same kind" });
        const result = await Entry.updateMany({ userId: req.user._id, [refField]: fromId }, { $set: { [refField]: toId } });
        await from.deleteOne();
        res.json({ success: true, data: { moved: result.modifiedCount } });
    });

    return { list, create, update, remove, reorder, merge };
};

module.exports = makeCrud;
