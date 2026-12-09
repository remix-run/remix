import { registerHooks } from 'node:module'

import { createServerComponentCompilerModuleHooks } from './lib/loaders.ts'

registerHooks(createServerComponentCompilerModuleHooks())
