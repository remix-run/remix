import { createRoot } from '@remix-run/component'
import { TableView } from './components.tsx'

let el = document.getElementById('app')!
let root = createRoot(el)
root.render(<TableView />)
