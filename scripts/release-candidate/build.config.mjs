import fs from 'node:fs';
import {resolve} from 'node:path';
import {defineConfig,externalizeDepsPlugin} from 'electron-vite';
import react from '@vitejs/plugin-react';
import inventory from '../build-inventory.cjs';
import {applyProductionCsp} from '../../src/main/services/windowSecurity.ts';
const repo=resolve('.'),root=resolve(process.env.GT_NORMAL_WINDOWS_ROOT||'');
if(!/^normal-windows-[a-zA-Z0-9-]+$/.test(root.slice(resolve(repo,'.superpowers').length+1))||!root.startsWith(resolve(repo,'.superpowers')+'/')&&!root.startsWith(resolve(repo,'.superpowers')+'\\'))throw Error('Owned normal build root required');
const source=resolve(root,'source'),output=resolve(root,'production');
export default defineConfig({
 main:{plugins:[externalizeDepsPlugin(),inventory.inventoryPlugin()],build:{outDir:resolve(output,'main'),rollupOptions:{input:resolve(source,'src/main/index.ts')}}},
 preload:{plugins:[externalizeDepsPlugin(),inventory.inventoryPlugin()],build:{outDir:resolve(output,'preload'),rollupOptions:{input:resolve(source,'src/preload/index.ts')}}},
 renderer:{root:resolve(source,'src/renderer'),resolve:{alias:{'@':resolve(source,'src/renderer'),'@shared':resolve(source,'src/shared')}},plugins:[react(),{name:'production-csp',transformIndexHtml:applyProductionCsp},inventory.inventoryPlugin()],build:{outDir:resolve(output,'renderer'),rollupOptions:{input:resolve(source,'src/renderer/index.html')}}}
});
