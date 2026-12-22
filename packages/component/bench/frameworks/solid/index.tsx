import { render } from 'solid-js/web'
import { TableView } from './components.tsx'

let el = document.getElementById('app')!
render(() => <TableView />, el)
