const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Settings = require("../models/Settings");
const MonthlyRecord = require("../models/MonthlyRecord");

// ---------------------------------------------------------------------------
// The money model (nothing is stored; everything is calculated from the entries)
//
//   income      salary, bonus, incentive, other income. Lands in the BANK (or the wallet, per source).
//   withdrawal  bank -> wallet. A transfer: it is NOT income and NOT an expense.
//   inflow      other cash in (family support, loan, savings). Lands in the wallet. NOT income.
//   expense     spent from the wallet.
//   loans       lend / repay_in / borrow / repay_out with a person. Moves wallet cash, but is NOT income and NOT an expense.
//
//   Bank   = opening bank + income received in bank - withdrawals + bank adjustment (match with the bank statement)
//   Wallet = opening wallet + withdrawals + other cash in + income received in wallet + adjustment - expense
//   Total money = Bank + Wallet
//   Savings (net) = Income - Expense
// ---------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, "0");
const sum = (list, fn) => list.reduce((s, x) => s + fn(x), 0);

const monthBounds = (monthKey) => {
    const [y, m] = monthKey.split("-").map(Number);
    const days = new Date(y, m, 0).getDate();
    return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(days)}`, days };
};

const GROUPS = ["earned", "family", "savings", "loan", "other"];
const LOAN_TYPES = ["lend", "repay_in", "borrow", "repay_out"];

// Who owes whom, month by month. rows: [{ _id: { m: "2026-01", p: "lima", type }, total }] (all loan entries up to the last month)
//   balance > 0: this person owes me (receivable).   balance < 0: I owe this person (payable).
const loanPositions = (rows, keys) => {
    const sorted = [...rows].sort((a, b) => a._id.m.localeCompare(b._id.m));
    const people = {};
    const out = {};
    let i = 0;
    keys.forEach((k) => {
        while (i < sorted.length && sorted[i]._id.m <= k) {
            const r = sorted[i];
            const p = (people[r._id.p] = people[r._id.p] || { lend: 0, repay_in: 0, borrow: 0, repay_out: 0 });
            p[r._id.type] += r.total;
            i += 1;
        }
        let receivable = 0;
        let payable = 0;
        Object.values(people).forEach((p) => {
            const balance = p.lend - p.repay_in - (p.borrow - p.repay_out);
            if (balance > 0) receivable += balance;
            else payable -= balance;
        });
        out[k] = { receivable, payable };
    });
    return out;
};
const loanRows = (userId, to) =>
    Entry.aggregate([
        { $match: { userId, deletedAt: null, type: { $in: LOAN_TYPES }, dateKey: { $lte: to } } },
        { $group: { _id: { m: { $substrBytes: ["$dateKey", 0, 7] }, p: { $toLower: "$person" }, type: "$type" }, total: { $sum: "$amount" } } },
    ]);

const loadCatalog = async (userId) => {
    const [settings, categories, sources] = await Promise.all([
        Settings.findOne({ userId }).lean(),
        Category.find({ userId }).sort({ order: 1, createdAt: 1 }).lean(),
        IncomeSource.find({ userId }).sort({ order: 1, createdAt: 1 }).lean(),
    ]);
    return {
        settings,
        categories,
        sources,
        catById: Object.fromEntries(categories.map((c) => [String(c._id), c])),
        srcById: Object.fromEntries(sources.map((s) => [String(s._id), s])),
    };
};

// where does an income entry land? (source setting; unknown source -> bank)
const landsInWallet = (src) => !!src && src.receivedIn === "wallet";

// Bank and wallet balance at the start of a month
const openingBefore = async (userId, settings, srcById, monthKey, from, to) => {
    const baseWallet = settings?.openingBalance?.amount || 0;
    const baseBank = settings?.openingBank?.amount || 0;
    const openDate = settings?.openingBalance?.date || "";
    if (openDate && openDate > to) return { wallet: 0, bank: 0 };
    if (openDate && openDate >= from) return { wallet: baseWallet, bank: baseBank };

    const dateFilter = openDate ? { $gte: openDate, $lt: from } : { $lt: from };
    const rows = await Entry.aggregate([
        { $match: { userId, deletedAt: null, dateKey: dateFilter } },
        { $group: { _id: { type: "$type", sourceId: "$sourceId" }, total: { $sum: "$amount" } } },
    ]);
    let wallet = baseWallet;
    let bank = baseBank;
    rows.forEach((r) => {
        const t = r.total;
        if (r._id.type === "expense") wallet -= t;
        else if (r._id.type === "withdrawal") {
            bank -= t;
            wallet += t;
        } else if (r._id.type === "deposit") {
            wallet -= t;
            bank += t;
        } else if (r._id.type === "inflow") {
            const src = srcById[String(r._id.sourceId)];
            if (src && !landsInWallet(src)) bank += t;
            else wallet += t;
        } else if (r._id.type === "repay_in" || r._id.type === "borrow") wallet += t;
        else if (r._id.type === "lend" || r._id.type === "repay_out") wallet -= t;
        else if (landsInWallet(srcById[String(r._id.sourceId)])) wallet += t;
        else bank += t;
    });

    const recFilter = { userId, monthKey: openDate ? { $gte: openDate.slice(0, 7), $lt: monthKey } : { $lt: monthKey } };
    const records = await MonthlyRecord.find(recFilter).lean();
    wallet += sum(records, (r) => r.adjustment?.amount || 0);
    bank += sum(records, (r) => r.bankAdjustment?.amount || 0);
    return { wallet, bank };
};

const srcRow = (s, amount) => ({ id: s._id, name: s.name, names: s.names, color: s.color, group: s.group, kind: s.kind, receivedIn: s.receivedIn, amount });
const unknownRow = (kind, amount) => ({ id: null, name: "-", names: {}, color: "#7F7F7F", group: "other", kind, receivedIn: kind === "income" ? "bank" : "wallet", amount });

// ---------------------------------------------------------------------------
// One month
// ---------------------------------------------------------------------------
const getMonthReport = async (userId, monthKey) => {
    const { from, to, days } = monthBounds(monthKey);
    const { settings, categories, sources, catById, srcById } = await loadCatalog(userId);
    const [record, entries] = await Promise.all([
        MonthlyRecord.findOne({ userId, monthKey }).lean(),
        Entry.find({ userId, deletedAt: null, dateKey: { $gte: from, $lte: to } }).sort({ dateKey: 1, createdAt: 1 }).lean(),
    ]);

    const of = (type) => entries.filter((e) => e.type === type);
    const expenses = of("expense");
    const incomes = of("income");
    const withdrawals = of("withdrawal");
    const inflows = of("inflow");
    const deposits = of("deposit");
    const loanList = entries.filter((e) => LOAN_TYPES.includes(e.type));
    const loanSum = (t) => sum(of(t), (e) => e.amount);
    const loanTotals = { given: loanSum("lend"), receivedBack: loanSum("repay_in"), borrowed: loanSum("borrow"), repaid: loanSum("repay_out") };

    // ---- expense by category
    const catTotals = {};
    expenses.forEach((e) => {
        const key = e.categoryId && catById[String(e.categoryId)] ? String(e.categoryId) : "none";
        catTotals[key] = catTotals[key] || { amount: 0, count: 0 };
        catTotals[key].amount += e.amount;
        catTotals[key].count += 1;
    });
    const expenseTotal = sum(expenses, (e) => e.amount);
    const pct = (n) => (expenseTotal ? n / expenseTotal : 0);
    const categoryRows = categories
        .filter((c) => c.isActive || catTotals[String(c._id)])
        .map((c) => {
            const t = catTotals[String(c._id)] || { amount: 0, count: 0 };
            return { id: c._id, name: c.name, names: c.names, color: c.color, isFocus: c.isFocus, isActive: c.isActive, amount: t.amount, count: t.count, pct: pct(t.amount), budget: c.monthlyBudget || 0 };
        });
    const uncategorized = catTotals.none ? { amount: catTotals.none.amount, count: catTotals.none.count, pct: pct(catTotals.none.amount) } : { amount: 0, count: 0, pct: 0 };

    const focus = categoryRows
        .filter((c) => c.isFocus)
        .map((c) => ({ id: c.id, name: c.name, names: c.names, color: c.color, total: c.amount, count: c.count, avg: c.count ? c.amount / c.count : 0, pct: c.pct }));
    const focusIds = new Set(categoryRows.filter((c) => c.isFocus).map((c) => String(c.id)));

    // ---- income and other cash in, by source
    const bySource = (list, kind) => {
        const totals = {};
        list.forEach((e) => {
            const key = e.sourceId && srcById[String(e.sourceId)] ? String(e.sourceId) : "none";
            totals[key] = (totals[key] || 0) + e.amount;
        });
        const rows = sources.filter((s) => (s.kind || "income") === kind && (s.isActive || totals[String(s._id)])).map((s) => srcRow(s, totals[String(s._id)] || 0));
        if (totals.none) rows.push(unknownRow(kind, totals.none));
        return rows;
    };
    const incomeRows = bySource(incomes, "income");
    const inflowRows = bySource(inflows, "inflow");
    const incomeTotal = sum(incomes, (e) => e.amount);
    const incomeToWallet = sum(incomes, (e) => (landsInWallet(srcById[String(e.sourceId)]) ? e.amount : 0));
    const incomeToBank = incomeTotal - incomeToWallet;
    const withdrawalTotal = sum(withdrawals, (e) => e.amount);
    const inflowTotal = sum(inflows, (e) => e.amount);
    // other cash in lands where its source says (unknown source -> wallet)
    const inflowToBank = sum(inflows, (e) => {
        const s = srcById[String(e.sourceId)];
        return s && !landsInWallet(s) ? e.amount : 0;
    });
    const inflowToWallet = inflowTotal - inflowToBank;
    const depositTotal = sum(deposits, (e) => e.amount);
    const inflowByGroup = Object.fromEntries(GROUPS.map((g) => [g, 0]));
    inflowRows.forEach((r) => {
        inflowByGroup[r.group] = (inflowByGroup[r.group] || 0) + r.amount;
    });

    // ---- bank and wallet
    const opening = await openingBefore(userId, settings, srcById, monthKey, from, to);
    const adjustment = record?.adjustment || { amount: 0, note: "" };
    const bankAdjustment = record?.bankAdjustment || { amount: 0, note: "" };
    const bank = {
        opening: opening.bank,
        income: incomeToBank,
        inflow: inflowToBank,
        deposits: depositTotal,
        withdrawals: withdrawalTotal,
        adjustment: bankAdjustment.amount || 0,
        closing: opening.bank + incomeToBank + inflowToBank + depositTotal - withdrawalTotal + (bankAdjustment.amount || 0),
    };
    const loanIn = loanTotals.receivedBack + loanTotals.borrowed; // loan money that came into the wallet
    const loanOut = loanTotals.given + loanTotals.repaid; // loan money that left the wallet
    const wallet = {
        opening: opening.wallet,
        withdrawals: withdrawalTotal,
        inflow: inflowToWallet,
        deposits: depositTotal,
        income: incomeToWallet,
        loanIn,
        loanOut,
        adjustment: adjustment.amount,
        expense: expenseTotal,
        closing: opening.wallet + withdrawalTotal + inflowToWallet + incomeToWallet + loanIn - loanOut + adjustment.amount - depositTotal - expenseTotal,
    };
    const net = incomeTotal - expenseTotal; // surplus / deficit
    const saved = incomeToBank - withdrawalTotal; // what stayed in the bank this month (income - withdrawals; the bank adjustment is not savings)
    const position = loanPositions(await loanRows(userId, to), [monthKey])[monthKey];

    // ---- cash count (compares with the wallet)
    const denominations = settings?.cashDenominations || [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];
    const notes = record?.cashCount?.notes || {};
    const coins = record?.cashCount?.coins || 0;
    const counted = sum(denominations, (d) => d * (Number(notes[String(d)]) || 0)) + coins;
    const cashCount = { denominations, notes, coins, counted, expected: wallet.closing, difference: counted === 0 ? 0 : counted - wallet.closing };

    // ---- data checks
    const expenseNoCategory = expenses.filter((e) => !e.categoryId || !catById[String(e.categoryId)]).length;
    const noSource = [...incomes, ...inflows].filter((e) => !e.sourceId || !srcById[String(e.sourceId)]).length;
    const checks = { expenseNoCategory, incomeNoSource: noSource, bankNegative: bank.closing < 0, ok: expenseNoCategory + noSource === 0 && bank.closing >= 0 };

    // ---- day-wise
    const dayTotals = {};
    const dayFocus = {};
    expenses.forEach((e) => {
        dayTotals[e.dateKey] = (dayTotals[e.dateKey] || 0) + e.amount;
        if (e.categoryId && focusIds.has(String(e.categoryId))) dayFocus[e.dateKey] = (dayFocus[e.dateKey] || 0) + e.amount;
    });
    const daily = [];
    for (let d = 1; d <= days; d += 1) {
        const key = `${monthKey}-${pad(d)}`;
        daily.push({ dateKey: key, day: d, total: dayTotals[key] || 0, focus: dayFocus[key] || 0 });
    }

    const slim = (e) => ({ _id: e._id, type: e.type, dateKey: e.dateKey, categoryId: e.categoryId, sourceId: e.sourceId, person: e.person, description: e.description, amount: e.amount, note: e.note, tags: e.tags || [], paymentMethod: e.paymentMethod || "", recurringId: e.recurringId || null });

    return {
        monthKey,
        from,
        to,
        days,
        // wallet numbers (kept as opening / closing for the cash count and older screens)
        opening: wallet.opening,
        closing: wallet.closing,
        adjustment,
        bankAdjustment,
        income: { total: incomeTotal, toBank: incomeToBank, toWallet: incomeToWallet, bySource: incomeRows },
        inflow: { total: inflowTotal, toBank: inflowToBank, toWallet: inflowToWallet, byGroup: inflowByGroup, bySource: inflowRows },
        withdrawals: { total: withdrawalTotal, count: withdrawals.length },
        deposits: { total: depositTotal, count: deposits.length },
        expense: expenseTotal,
        bank,
        wallet,
        totalMoney: bank.closing + wallet.closing,
        net,
        saved,
        savingsRate: incomeTotal ? saved / incomeTotal : 0,
        loans: { ...loanTotals, receivable: position.receivable, payable: position.payable },
        netWorth: bank.closing + wallet.closing + position.receivable - position.payable,
        avgDaily: days ? expenseTotal / days : 0,
        focus,
        categories: categoryRows,
        uncategorized,
        cashCount,
        checks,
        daily,
        expenses: expenses.map(slim),
        incomes: incomes.map(slim),
        loanList: loanList.map(slim),
        withdrawalList: withdrawals.map(slim),
        inflowList: inflows.map(slim),
        depositList: deposits.map(slim),
    };
};

// ---------------------------------------------------------------------------
// Many months (Year report, Dashboard). Whole months: fromMonth .. toMonth.
// ---------------------------------------------------------------------------
const monthKeysBetween = (fromMonth, toMonth) => {
    const keys = [];
    let [y, m] = fromMonth.split("-").map(Number);
    const [ey, em] = toMonth.split("-").map(Number);
    while ((y < ey || (y === ey && m <= em)) && keys.length < 36) {
        keys.push(`${y}-${pad(m)}`);
        m += 1;
        if (m > 12) {
            m = 1;
            y += 1;
        }
    }
    return keys;
};

const getRangeReport = async (userId, fromMonth, toMonth) => {
    const keys = monthKeysBetween(fromMonth, toMonth);
    if (keys.length === 0) return null;
    const first = monthBounds(keys[0]);
    const last = monthBounds(keys[keys.length - 1]);

    const { settings, categories, sources, srcById } = await loadCatalog(userId);
    const [records, rows] = await Promise.all([
        MonthlyRecord.find({ userId, monthKey: { $in: keys } }).lean(),
        Entry.aggregate([
            { $match: { userId, deletedAt: null, dateKey: { $gte: first.from, $lte: last.to } } },
            {
                $group: {
                    _id: { m: { $substrBytes: ["$dateKey", 0, 7] }, type: "$type", categoryId: "$categoryId", sourceId: "$sourceId" },
                    total: { $sum: "$amount" },
                    count: { $sum: 1 },
                },
            },
        ]),
    ]);

    const recByMonth = Object.fromEntries(records.map((r) => [r.monthKey, r]));
    const idx = Object.fromEntries(keys.map((k, i) => [k, i]));
    const n = keys.length;
    const zeros = () => new Array(n).fill(0);

    const months = keys.map((k) => ({
        monthKey: k,
        days: monthBounds(k).days,
        expense: 0,
        expenseCount: 0,
        income: 0,
        incomeToBank: 0,
        incomeToWallet: 0,
        withdrawals: 0,
        deposits: 0,
        inflowToBank: 0,
        lend: 0,
        repay_in: 0,
        borrow: 0,
        repay_out: 0,
        inflow: 0,
        inflowByGroup: Object.fromEntries(GROUPS.map((g) => [g, 0])),
        focus: 0,
        focusCount: 0,
        noCategory: 0,
        noSource: 0,
    }));
    const catRows = Object.fromEntries(
        categories.map((c) => [String(c._id), { id: c._id, name: c.name, names: c.names, color: c.color, isFocus: c.isFocus, isActive: c.isActive, budget: c.monthlyBudget || 0, months: zeros(), total: 0, count: 0 }])
    );
    const srcRows = Object.fromEntries(
        sources.map((s) => [String(s._id), { id: s._id, name: s.name, names: s.names, color: s.color, group: s.group, kind: s.kind || "income", isActive: s.isActive, months: zeros(), total: 0 }])
    );
    const uncategorized = { months: zeros(), total: 0 };

    rows.forEach((r) => {
        const i = idx[r._id.m];
        if (i === undefined) return;
        const mo = months[i];
        const { type } = r._id;
        if (type === "expense") {
            const key = r._id.categoryId ? String(r._id.categoryId) : "";
            mo.expense += r.total;
            mo.expenseCount += r.count;
            if (key && catRows[key]) {
                const c = catRows[key];
                c.months[i] += r.total;
                c.total += r.total;
                c.count += r.count;
                if (c.isFocus) {
                    mo.focus += r.total;
                    mo.focusCount += r.count;
                }
            } else {
                mo.noCategory += r.count;
                uncategorized.months[i] += r.total;
                uncategorized.total += r.total;
            }
        } else if (type === "withdrawal") {
            mo.withdrawals += r.total;
        } else if (type === "deposit") {
            mo.deposits += r.total;
        } else if (LOAN_TYPES.includes(type)) {
            mo[type] += r.total;
        } else {
            const key = r._id.sourceId ? String(r._id.sourceId) : "";
            const src = key ? srcById[key] : null;
            if (type === "income") {
                mo.income += r.total;
                if (landsInWallet(src)) mo.incomeToWallet += r.total;
                else mo.incomeToBank += r.total;
            } else {
                mo.inflow += r.total;
                if (src && !landsInWallet(src)) mo.inflowToBank += r.total;
                mo.inflowByGroup[src ? src.group : "other"] += r.total;
            }
            if (key && srcRows[key]) {
                srcRows[key].months[i] += r.total;
                srcRows[key].total += r.total;
            } else {
                mo.noSource += r.count;
            }
        }
    });

    const positions = loanPositions(await loanRows(userId, last.to), keys);

    // balance chain: bank and wallet
    const opening = await openingBefore(userId, settings, srcById, keys[0], first.from, first.to);
    let walletCarry = opening.wallet;
    let bankCarry = opening.bank;
    const denominations = settings?.cashDenominations || [];
    months.forEach((mo) => {
        const rec = recByMonth[mo.monthKey];
        const adjustment = rec?.adjustment?.amount || 0;
        mo.adjustment = adjustment;
        mo.walletOpening = walletCarry;
        mo.bankOpening = bankCarry;
        mo.loanIn = mo.repay_in + mo.borrow; // loan money into the wallet
        mo.loanOut = mo.lend + mo.repay_out; // loan money out of the wallet
        mo.walletIn = mo.withdrawals + (mo.inflow - mo.inflowToBank) + mo.incomeToWallet + mo.loanIn; // all cash that came into the wallet
        mo.walletClosing = walletCarry + mo.walletIn + adjustment - mo.expense - mo.loanOut - mo.deposits;
        mo.bankAdjustment = rec?.bankAdjustment?.amount || 0;
        mo.bankClosing = bankCarry + mo.incomeToBank + mo.inflowToBank + mo.deposits - mo.withdrawals + mo.bankAdjustment;
        mo.totalMoney = mo.walletClosing + mo.bankClosing;
        mo.net = mo.income - mo.expense;
        mo.saved = mo.incomeToBank - mo.withdrawals; // what stayed in the bank this month
        mo.savingsRate = mo.income ? mo.saved / mo.income : 0;
        mo.receivable = positions[mo.monthKey].receivable;
        mo.payable = positions[mo.monthKey].payable;
        mo.netWorth = mo.totalMoney + mo.receivable - mo.payable;
        mo.avgDaily = mo.days ? mo.expense / mo.days : 0;
        mo.focusPct = mo.expense ? mo.focus / mo.expense : 0;
        mo.checksOk = mo.noCategory + mo.noSource === 0 && mo.bankClosing >= 0;
        const notes = rec?.cashCount?.notes || {};
        const counted = denominations.reduce((s, d) => s + d * (Number(notes[String(d)]) || 0), 0) + (rec?.cashCount?.coins || 0);
        mo.cashStatus = counted === 0 ? "none" : counted === mo.walletClosing ? "ok" : "bad";
        walletCarry = mo.walletClosing;
        bankCarry = mo.bankClosing;
    });

    const totalExpense = sum(months, (m) => m.expense);
    const totalIncome = sum(months, (m) => m.income);
    const inflowByGroup = Object.fromEntries(GROUPS.map((g) => [g, sum(months, (m) => m.inflowByGroup[g])]));
    const categoryList = Object.values(catRows)
        .filter((c) => c.isActive || c.total)
        .map((c) => ({ ...c, pct: totalExpense ? c.total / totalExpense : 0 }));
    const sourceList = Object.values(srcRows).filter((s) => s.isActive || s.total);
    const lastMonth = months[months.length - 1];
    const usedMonths = months.filter((m) => m.expense > 0);

    return {
        fromMonth: keys[0],
        toMonth: keys[keys.length - 1],
        keys,
        months,
        totals: {
            income: totalIncome,
            expense: totalExpense,
            net: totalIncome - totalExpense,
            saved: sum(months, (m) => m.saved),
            savingsRate: totalIncome ? sum(months, (m) => m.saved) / totalIncome : 0,
            loanGiven: sum(months, (m) => m.lend),
            loanBack: sum(months, (m) => m.repay_in),
            loanBorrowed: sum(months, (m) => m.borrow),
            loanRepaid: sum(months, (m) => m.repay_out),
            withdrawals: sum(months, (m) => m.withdrawals),
            deposits: sum(months, (m) => m.deposits),
            inflow: sum(months, (m) => m.inflow),
            inflowByGroup,
            focus: sum(months, (m) => m.focus),
            focusCount: sum(months, (m) => m.focusCount),
            adjustment: sum(months, (m) => m.adjustment),
            bankAdjustment: sum(months, (m) => m.bankAdjustment),
            avgMonthlyExpense: usedMonths.length ? totalExpense / usedMonths.length : 0,
        },
        closing: { wallet: lastMonth.walletClosing, bank: lastMonth.bankClosing, total: lastMonth.totalMoney, receivable: lastMonth.receivable, payable: lastMonth.payable, netWorth: lastMonth.netWorth },
        categories: categoryList,
        uncategorized,
        sources: sourceList,
        focus: categoryList.filter((c) => c.isFocus),
    };
};

// ---------------------------------------------------------------------------
// Month-wise statement behind a dashboard box.
//   kind: income | inflow | withdrawal | expense | focus (needs categoryId)
// Returns every month of the range with its groups (source or category) and, where useful, the entries
// (date, description, amount), so the screen can show "January: Salary - 19650 ... Total".
// ---------------------------------------------------------------------------
const getStatement = async (userId, fromMonth, toMonth, kind, categoryId) => {
    const keys = monthKeysBetween(fromMonth, toMonth);
    if (keys.length === 0) return null;
    const { categories, sources, catById, srcById } = await loadCatalog(userId);
    const from = monthBounds(keys[0]).from;
    const to = monthBounds(keys[keys.length - 1]).to;

    const type = kind === "focus" ? "expense" : kind; // "loan" = every loan entry, grouped by person
    const filter = { userId, deletedAt: null, type: kind === "loan" ? { $in: LOAN_TYPES } : type, dateKey: { $gte: from, $lte: to } };
    if (kind === "focus") filter.categoryId = categoryId;
    const entries = await Entry.find(filter).sort({ dateKey: 1, createdAt: 1 }).lean();

    const withItems = kind !== "expense"; // the expense statement lists categories only (it can be very long)
    const idx = Object.fromEntries(keys.map((k, i) => [k, i]));
    const months = keys.map((k) => ({ monthKey: k, total: 0, count: 0, groups: {} }));
    const order = {};
    (type === "expense" ? categories : sources).forEach((x, i) => {
        order[String(x._id)] = i;
    });

    entries.forEach((e) => {
        const mo = months[idx[e.dateKey.slice(0, 7)]];
        if (!mo) return;
        let key = "all";
        let meta = { id: null, name: "", names: {}, color: "#7F7F7F", group: "other" };
        if (type === "expense") {
            const c = e.categoryId ? catById[String(e.categoryId)] : null;
            key = c ? String(c._id) : "none";
            meta = c ? { id: c._id, name: c.name, names: c.names, color: c.color } : { id: null, name: "-", names: {}, color: "#7F7F7F" };
        } else if (type === "loan") {
            key = String(e.person || "").toLowerCase();
            meta = { id: key, name: e.person, names: {}, color: "#7F7F7F" };
        } else if (type !== "withdrawal" && type !== "deposit") {
            const s = e.sourceId ? srcById[String(e.sourceId)] : null;
            key = s ? String(s._id) : "none";
            meta = s ? { id: s._id, name: s.name, names: s.names, color: s.color, group: s.group } : { id: null, name: "-", names: {}, color: "#7F7F7F", group: "other" };
        }
        const g = (mo.groups[key] = mo.groups[key] || { ...meta, order: order[key] ?? 999, total: 0, count: 0, items: [] });
        g.total += e.amount;
        g.count += 1;
        if (withItems) g.items.push({ _id: e._id, type: e.type, dateKey: e.dateKey, description: e.description, amount: e.amount });
        mo.total += e.amount;
        mo.count += 1;
    });

    const out = months.map((mo) => ({ monthKey: mo.monthKey, total: mo.total, count: mo.count, groups: Object.values(mo.groups).sort((a, b) => a.order - b.order) }));
    return { kind, fromMonth: keys[0], toMonth: keys[keys.length - 1], keys, total: sum(out, (m) => m.total), count: sum(out, (m) => m.count), months: out };
};

module.exports = { getMonthReport, getRangeReport, getStatement };
