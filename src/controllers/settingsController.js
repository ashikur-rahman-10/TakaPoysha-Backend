const Settings = require("../models/Settings");
const asyncHandler = require("../utils/asyncHandler");

const ALLOWED = [
    "currency",
    "language",
    "theme",
    "timezone",
    "dateFormat",
    "openingBalance",
    "openingBank",
    "extraFields",
    "paymentMethods",
    "budgetAlertPercent",
    "incomeMode",
    "refundHandling",
    "carryOver",
    "focusCategoryIds",
    "salaryTracker",
    "cashDenominations",
    "entryForm",
    "features",
    "ui",
];

const isPlainObject = (v) => v && typeof v === "object" && !Array.isArray(v);

const getOrCreate = async (userId) => {
    let settings = await Settings.findOne({ userId });
    if (!settings) settings = await Settings.create({ userId });
    return settings;
};

const getSettings = asyncHandler(async (req, res) => {
    const settings = await getOrCreate(req.user._id);
    res.json({ success: true, data: settings });
});

const updateSettings = asyncHandler(async (req, res) => {
    const settings = await getOrCreate(req.user._id);
    const body = req.body || {};

    ALLOWED.forEach((key) => {
        if (body[key] === undefined) return;
        if (isPlainObject(body[key])) {
            // merge nested objects key by key, so partial updates are safe
            Object.keys(body[key]).forEach((sub) => settings.set(`${key}.${sub}`, body[key][sub]));
        } else if (key === "paymentMethods") {
            const list = Array.isArray(body[key]) ? body[key] : [];
            settings.set(key, [...new Set(list.map((m) => String(m).trim().slice(0, 40)).filter(Boolean))].slice(0, 20));
        } else {
            settings.set(key, body[key]);
        }
    });

    await settings.save(); // runs enum / min / max validation
    res.json({ success: true, data: settings });
});

module.exports = { getSettings, updateSettings, ALLOWED };
