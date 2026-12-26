const Settings = require("../models/Settings");
const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Account = require("../models/Account");
const MonthlyRecord = require("../models/MonthlyRecord");
const RecurringEntry = require("../models/RecurringEntry");
const EntryHistory = require("../models/EntryHistory");
const DashboardLayout = require("../models/DashboardLayout");
const User = require("../models/User");
const admin = require("../config/firebase");
const asyncHandler = require("../utils/asyncHandler");
const FamilyLink = require("../models/FamilyLink");
const migrateUser = require("../utils/migrate");
const { runRecurring } = require("../utils/recurring");

// POST /api/auth/sync - called right after login. The auth middleware already
// created the user + defaults if needed, so this only refreshes profile info.
const sync = asyncHandler(async (req, res) => {
    const user = req.user;
    await migrateUser(user._id); // upgrades accounts created by an older version
    await runRecurring(user._id).catch((err) => console.error("recurring failed:", err.message));
    const { displayName } = req.body || {};
    if (displayName && typeof displayName === "string" && displayName.trim() !== user.displayName) {
        user.displayName = displayName.trim().slice(0, 80);
        await user.save();
    }
    const settings = await Settings.findOne({ userId: user._id }).lean();
    res.json({ success: true, data: { user, settings } });
});

// DELETE /api/auth/account  { confirm: "DELETE" }
// Removes everything of this user (all entries, categories, sources, settings ...) and the Firebase login.
// There is no undo: the person should download a backup first (the screen tells them).
const deleteAccount = asyncHandler(async (req, res) => {
    if (req.body?.confirm !== "DELETE") return res.status(400).json({ success: false, message: 'Send { "confirm": "DELETE" } to confirm' });
    const userId = req.user._id;
    for (const Model of [Entry, Category, IncomeSource, Account, MonthlyRecord, RecurringEntry, EntryHistory, DashboardLayout, Settings]) {
        await Model.deleteMany({ userId });
    }
    await FamilyLink.updateMany({ $or: [{ fromUser: userId }, { toUser: userId }] }, { $set: { status: "ended" } });
    await User.deleteOne({ _id: userId });

    let authDeleted = true;
    try {
        await admin.auth().deleteUser(req.user.firebaseUid);
    } catch (err) {
        if (err.code !== "auth/user-not-found") {
            authDeleted = false;
            console.error("firebase deleteUser failed:", err.message);
        }
    }
    res.json({ success: true, data: { deleted: true, authDeleted } });
});

module.exports = { sync, deleteAccount };
