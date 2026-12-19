process.on('message', () => {
  process.send?.({ kind: 'broken', message: process.env.LOADER_SAYS });
});
