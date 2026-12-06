import { hash, argon2id } from 'argon2';
const bytes = [];
for await(const chunk of process.stdin) bytes.push(chunk);
const password = Buffer.concat(bytes).toString('utf8').replace(/\r?\n$/,'');
if (password.length < 14) throw new Error('Use at least 14 characters.');
console.log(await hash(password,{type:argon2id,memoryCost:65536,timeCost:3,parallelism:1}));
