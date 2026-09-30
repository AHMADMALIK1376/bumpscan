// Stands in for the bundled CLI in run.test.ts. What it does depends on the target it gets.
const args = process.argv.slice(2);
const target = args[args.length - 1];

if (target === "fail@1") {
  process.stderr.write("\u001b[31m404 Not Found - GET https://registry.npmjs.org/fail\u001b[39m\n");
  process.exit(1);
} else if (target === "slow@1") {
  // Waits until it is killed.
  setInterval(() => {}, 1000);
} else if (target === "noisy@1") {
  process.stdout.write("npm warn something\n" + JSON.stringify({ args, cwd: process.cwd() }));
} else if (target === "silent@1") {
  process.stdout.write("nothing to see");
} else {
  process.stdout.write(
    JSON.stringify({ args, cwd: process.cwd(), electronAsNode: process.env.ELECTRON_RUN_AS_NODE }),
  );
}
