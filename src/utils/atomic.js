const mongoose = require("mongoose");

// Runs fn(session) in a transaction (Atlas supports them), so two linked writes never end up half done.
// A local MongoDB without a replica set cannot do transactions: then it runs without one.
const atomic = async (fn) => {
    const session = await mongoose.startSession();
    try {
        let out;
        await session.withTransaction(async () => {
            out = await fn(session);
        });
        return out;
    } catch (err) {
        if (/replica set|Transaction numbers/i.test(String(err.message))) return fn(null);
        throw err;
    } finally {
        session.endSession();
    }
};

module.exports = atomic;
