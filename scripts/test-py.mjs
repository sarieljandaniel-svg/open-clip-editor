// Runs the Python worker tests (workers/test_*.py) with the project's Python (.venv, or CLIP_PYTHON).
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {PYTHON,ROOT,localEnv} from '../server/config.mjs';
const modules=fs.readdirSync(path.join(ROOT,'workers')).filter(f=>/^test_.*\.py$/.test(f)).map(f=>`workers.${f.slice(0,-3)}`);
if(!fs.existsSync(PYTHON)){console.error(`Python not found at ${PYTHON}. Run npm run setup first.`);process.exit(1);}
const r=spawnSync(PYTHON,['-m','unittest',...modules],{cwd:ROOT,env:localEnv(),stdio:'inherit',windowsHide:true});
process.exit(r.status??1);
