import { mount } from 'svelte'
import TableView from './TableView.svelte'

let el = document.getElementById('app')!
mount(TableView, { target: el })
