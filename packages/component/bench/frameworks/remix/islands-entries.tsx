import { clientEntry } from '@remix-run/component'
import {
  DropdownMenu as BaseDropdownMenu,
  FormWidgets as BaseFormWidgets,
  MetricCard as BaseMetricCard,
  SearchInput as BaseSearchInput,
} from './components.tsx'

const ENTRY_URL = '/remix/dist/islands-entries.js'

export const MetricCard = clientEntry(`${ENTRY_URL}#MetricCard`, BaseMetricCard)
export const SearchInput = clientEntry(`${ENTRY_URL}#SearchInput`, BaseSearchInput)
export const DropdownMenu = clientEntry(`${ENTRY_URL}#DropdownMenu`, BaseDropdownMenu)
export const FormWidgets = clientEntry(`${ENTRY_URL}#FormWidgets`, BaseFormWidgets)
