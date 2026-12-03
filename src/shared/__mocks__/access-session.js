// Route suites focused on other modules supply a signed token and simulate its live session.
const loadSessionAccount = async ({ sub, role }) => ({ _id: sub, role });

module.exports = { loadSessionAccount };
