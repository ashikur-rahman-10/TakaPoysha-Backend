const admin = require("../config/firebase");
const User = require("../models/User");
const { createDefaultsForUser } = require("../utils/defaults");
const asyncHandler = require("../utils/asyncHandler");

// Verifies the Firebase ID token, finds (or creates) the user and sets req.user.
// A brand new user gets default settings, categories and income sources.
const auth = asyncHandler(async (req, res, next) => {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) {
        return res.status(401).json({ success: false, message: "Login required" });
    }

    let decoded;
    try {
        decoded = await admin.auth().verifyIdToken(header.slice(7));
    } catch (err) {
        return res.status(401).json({ success: false, message: "Invalid or expired token" });
    }

    let user = await User.findOne({ firebaseUid: decoded.uid });
    if (!user) {
        try {
            user = await User.create({
                firebaseUid: decoded.uid,
                email: decoded.email,
                displayName: decoded.name || "",
                photoURL: decoded.picture || "",
            });
            await createDefaultsForUser(user._id, req.headers["x-lang"] === "bn" ? "bn" : "en");
        } catch (err) {
            // Two first requests at the same time: the other one created the user.
            if (err.code !== 11000) throw err;
            user = await User.findOne({ firebaseUid: decoded.uid });
        }
    }

    req.user = user;
    next();
});

module.exports = auth;
