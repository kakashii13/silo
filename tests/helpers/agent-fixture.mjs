// Agente ficticio: sin red ni IA. `data.mode` elige el comportamiento.
let text = '';
for await (const chunk of process.stdin) text += chunk;
const { data, permissions } = JSON.parse(text);
const reply = (value) => process.stdout.write(JSON.stringify(value));
const denied = async (action) => {
  try {
    await action();
    return false;
  } catch (err) {
    return err.code === 'ERR_ACCESS_DENIED';
  }
};

switch (data.mode) {
  case 'hang':
    setInterval(() => undefined, 1_000);
    break;
  case 'flood':
    for (;;) await new Promise((r) => process.stdout.write('x'.repeat(65_536), r));
  case 'garbage':
    process.stdout.write('no es JSON');
    break;
  case 'crash':
    process.stderr.write('clave-secreta');
    process.exitCode = 3;
    break;
  case 'inspect':
    reply({
      type: 'ok',
      output: {
        env: Object.keys(process.env),
        cwd: process.cwd(),
        permissions,
        noRead: await denied(async () => (await import('node:fs')).readFileSync(data.file)),
        noWrite: await denied(async () => (await import('node:fs')).writeFileSync('x', 'x')),
        noSpawn: await denied(async () => (await import('node:child_process')).spawnSync(process.execPath, ['-v'])),
      },
    });
    break;
  default:
    reply({ type: 'ok', output: { found: 2 }, detail: 'Dos resultados ficticios' });
}
