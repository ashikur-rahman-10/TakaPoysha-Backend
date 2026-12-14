const fs = require("fs");
const path = require("path");

// Reads the Firebase service account from FIREBASE_SERVICE_ACCOUNT. Accepted formats:
//   1. a path to the JSON file          ./serviceAccountKey.json        (easiest for local work)
//   2. the raw JSON text                {"type":"service_account",...}
//   3. base64 of the JSON file          (good for Vercel; UTF-8 or UTF-16 from Windows PowerShell)
const clean = (text) => text.replace(/^\uFEFF/, "").trim();

const decodeBase64 = (value) => {
    const buf = Buffer.from(value, "base64");
    const utf16 = (buf[0] === 0xff && buf[1] === 0xfe) || buf.includes(0);
    return clean(buf.toString(utf16 ? "utf16le" : "utf8"));
};

const loadServiceAccount = (value = process.env.FIREBASE_SERVICE_ACCOUNT) => {
    const raw = clean(String(value || "").replace(/^["']|["']$/g, ""));
    if (!raw) {
        throw new Error("FIREBASE_SERVICE_ACCOUNT is empty. Put the path of your service account JSON file in server/.env");
    }

    let text;
    if (raw.startsWith("{")) {
        text = raw;
    } else {
        const candidates = [path.resolve(process.cwd(), raw), path.resolve(__dirname, "../..", raw)];
        const file = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
        if (file) text = clean(fs.readFileSync(file, "utf8"));
        else if (/\.json$/i.test(raw)) throw new Error(`Service account file not found: ${raw} (looked in ${candidates.join(" and ")})`);
        else text = decodeBase64(raw);
    }

    let json;
    try {
        json = JSON.parse(text);
    } catch (err) {
        throw new Error("FIREBASE_SERVICE_ACCOUNT is not valid JSON. Use the file path, the raw JSON, or base64 of the JSON file.");
    }
    if (!json.private_key || !json.client_email) {
        throw new Error("This JSON is not a Firebase service account key (private_key / client_email missing).");
    }
    json.private_key = json.private_key.replace(/\\n/g, "\n");
    return json;
};

module.exports = loadServiceAccount;
