import { spawn } from 'node:child_process'
import path from 'node:path'

// `next start` binds to 0.0.0.0 and honours the injected PORT environment
// variable (falling back to 3000 locally).
const port = process.env.PORT || '3000'
const nextBin = path.join(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'next.cmd' : 'next',
)

const child = spawn(nextBin, ['start', '-H', '0.0.0.0', '-p', String(port)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
