const admin = require("firebase-admin");
const loadServiceAccount = require("./serviceAccount");

if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(loadServiceAccount()) });
}

module.exports = admin;
