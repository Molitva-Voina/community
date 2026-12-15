const { AsyncLocalStorage } = require('node:async_hooks');

const commands = new AsyncLocalStorage();

// Existing services open callback transactions. Inside a keyed HTTP command
// they must join the transaction that also commits the replay response.
function scopedClient(client) {
  return new Proxy(client, {
    get(target, key) {
      const tx = commands.getStore();
      if (!tx) return target[key];
      if (key === '$transaction') {
        return (work) => {
          if (typeof work !== 'function') throw new TypeError('Expected a transaction callback');
          return work(tx);
        };
      }
      return tx[key];
    },
  });
}

module.exports = { scopedClient, withCommand: (tx, work) => commands.run(tx, work) };
