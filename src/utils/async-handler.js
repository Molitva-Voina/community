module.exports = (handler) => (req, res, next) =>
  Promise.resolve()
    .then(() => (req.executeCommand ? req.executeCommand(handler) : handler(req, res, next)))
    .catch(next);
