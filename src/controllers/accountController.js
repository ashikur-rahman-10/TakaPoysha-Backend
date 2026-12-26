const Account = require("../models/Account");
const Entry = require("../models/Entry");
const makeCrud = require("./crudFactory");
const asyncHandler = require("../utils/asyncHandler");
const { isObjectId } = require("../utils/helpers");

const crud = makeCrud({
    Model: Account,
    refField: "accountId",
    label: "Account",
    allowed: ["name", "names", "color", "kind", "openingBalance", "isActive"],
});

// An account may be deleted only when nothing uses it (entries, or transfers from / to it). Otherwise it is archived.
const remove = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!isObjectId(id)) return res.status(400).json({ success: false, message: "Invalid id" });
    const item = await Account.findOne({ _id: id, userId: req.user._id });
    if (!item) return res.status(404).json({ success: false, message: "Account not found" });
    if (item.kind === "family") return res.status(400).json({ success: false, message: "This account belongs to a family member" });
    const used = await Entry.countDocuments({ userId: req.user._id, $or: [{ accountId: id }, { fromAccount: id }, { toAccount: id }] });
    if (used === 0) {
        await item.deleteOne();
        return res.json({ success: true, data: { deleted: true } });
    }
    item.isActive = false;
    await item.save();
    res.json({ success: true, data: { archived: true, used } });
});

// Merging would break transfers, so it is not offered for accounts
const merge = (req, res) => res.status(400).json({ success: false, message: "Accounts cannot be merged" });

// "family" accounts are made by the family page only
const guardKind = (handler) => (req, res, next) => {
    if (req.body?.kind === "family") delete req.body.kind;
    return handler(req, res, next);
};

module.exports = { ...crud, create: guardKind(crud.create), update: guardKind(crud.update), remove, merge };
