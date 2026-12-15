if (!process.features.typescript) {
  const hook = process.argv[2] === 'githook';
  const next = hook ? ' The team git rules are skipped until then.' : '';
  console.error(`kuberagents runs its TypeScript directly, which needs Node 22.18 or newer. This is Node ${process.versions.node}: install a newer one from https://nodejs.org.${next}`);
  process.exit(hook ? 0 : 1);
}
await import('./kuba.ts');
