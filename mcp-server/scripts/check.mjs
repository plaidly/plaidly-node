const modules = [
  '../src/config.js',
  '../src/service.js',
  '../src/server.js',
];

for (const modulePath of modules) {
  await import(modulePath);
}
