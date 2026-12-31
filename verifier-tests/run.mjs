import { cases, benchmark } from './cases.mjs'
let passed = 0
for (const [i, test] of cases.entries()) {
  const id = 'T' + String(i + 1).padStart(2, '0')
  try {
    await test()
    passed++
  } catch (error) {
    console.error(id, error)
  }
}
console.log(passed + '/40 passed (T20–T21 use VERIFY.md §6 signature precedence)')
if (passed !== 40) process.exitCode = 1
else if (process.argv.includes('--bench')) await benchmark()
