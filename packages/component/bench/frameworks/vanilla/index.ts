import {
  ACTIVITIES,
  CHART_DATA,
  CHECKBOX_LABELS,
  DROPDOWN_ACTIONS,
  METRIC_CARDS,
  RADIO_LABELS,
  buildData,
  get1000Rows,
  get10000Rows,
  remove,
  sortRows,
  swapRows,
  updatedEvery10thRow,
} from '../shared.ts'
import type { Row } from '../shared.ts'

let appRoot = document.getElementById('app')!

type TableRowEntry = {
  tr: HTMLTableRowElement
  labelText: Text
}

function createRowTemplate(): HTMLTableRowElement {
  let tr = document.createElement('tr')
  let tdId = document.createElement('td')
  tdId.className = 'col-md-1'
  let tdLabel = document.createElement('td')
  tdLabel.className = 'col-md-4'
  let aLabel = document.createElement('a')
  aLabel.href = '#'
  aLabel.appendChild(document.createTextNode(''))
  tdLabel.appendChild(aLabel)

  let tdRemove = document.createElement('td')
  tdRemove.className = 'col-md-1'
  let aRemove = document.createElement('a')
  aRemove.href = '#'
  let spanRemove = document.createElement('span')
  spanRemove.className = 'glyphicon glyphicon-remove'
  spanRemove.setAttribute('aria-hidden', 'true')
  aRemove.appendChild(spanRemove)
  tdRemove.appendChild(aRemove)

  let tdSpacer = document.createElement('td')
  tdSpacer.className = 'col-md-6'

  tr.append(tdId, tdLabel, tdRemove, tdSpacer)
  return tr
}

const ROW_TEMPLATE = createRowTemplate()

function createDropdownMenu(): HTMLDivElement {
  let wrapper = document.createElement('div')
  wrapper.style.position = 'relative'
  wrapper.style.display = 'inline-block'

  let open = false
  let hovered = false
  let menuEl: HTMLDivElement | null = null

  let btn = document.createElement('button')
  btn.className = 'btn btn-primary'
  btn.textContent = '⋮'
  btn.style.padding = '4px 8px'
  btn.style.fontSize = '12px'
  btn.style.backgroundColor = '#337ab7'

  function closeMenu() {
    if (!open) return
    open = false
    menuEl?.remove()
    menuEl = null
  }

  function openMenu() {
    if (open) return
    open = true
    let menu = document.createElement('div')
    menu.style.position = 'absolute'
    menu.style.top = '100%'
    menu.style.right = '0'
    menu.style.backgroundColor = '#fff'
    menu.style.border = '1px solid #ddd'
    menu.style.borderRadius = '4px'
    menu.style.boxShadow = '0 4px 8px rgba(0,0,0,0.1)'
    menu.style.zIndex = '1000'
    menu.style.minWidth = '150px'
    menu.style.marginTop = '4px'
    menu.addEventListener('mouseleave', closeMenu)

    for (let i = 0; i < DROPDOWN_ACTIONS.length; i++) {
      let item = document.createElement('div')
      item.textContent = DROPDOWN_ACTIONS[i]
      item.style.padding = '8px 12px'
      item.style.cursor = 'pointer'
      item.style.borderBottom = i < DROPDOWN_ACTIONS.length - 1 ? '1px solid #eee' : 'none'
      item.addEventListener('click', (e) => {
        e.stopPropagation()
        closeMenu()
      })
      item.addEventListener('mouseenter', () => {
        item.style.backgroundColor = '#f5f5f5'
      })
      item.addEventListener('mouseleave', () => {
        item.style.backgroundColor = '#fff'
      })
      menu.appendChild(item)
    }

    menuEl = menu
    wrapper.appendChild(menu)
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (open) closeMenu()
    else openMenu()
  })
  btn.addEventListener('mouseenter', () => {
    hovered = true
    btn.style.backgroundColor = '#286090'
  })
  btn.addEventListener('mouseleave', () => {
    hovered = false
    btn.style.backgroundColor = hovered ? '#286090' : '#337ab7'
  })
  btn.addEventListener('focus', () => {
    btn.style.outline = '2px solid #222'
    btn.style.outlineOffset = '2px'
  })
  btn.addEventListener('blur', () => {
    btn.style.outline = ''
  })

  wrapper.appendChild(btn)
  return wrapper
}

function createDashboardView(onSwitchToTable: () => void): HTMLDivElement {
  let dashboardRows = buildData(300)
  let rowElements = new Map<number, HTMLTableRowElement>()

  let container = document.createElement('div')
  container.className = 'container'
  container.style.maxWidth = '1400px'

  let header = document.createElement('div')
  header.style.display = 'flex'
  header.style.marginBottom = '20px'
  header.style.alignItems = 'center'
  header.style.justifyContent = 'space-between'

  let h1 = document.createElement('h1')
  h1.style.margin = '0'
  h1.textContent = 'Dashboard'

  let switchBtn = document.createElement('button')
  switchBtn.id = 'switchToTable'
  switchBtn.className = 'btn btn-primary'
  switchBtn.type = 'button'
  switchBtn.textContent = 'Switch to Table'
  switchBtn.addEventListener('click', onSwitchToTable)
  switchBtn.addEventListener('focus', () => {
    switchBtn.style.outline = '2px solid #222'
    switchBtn.style.outlineOffset = '2px'
  })
  switchBtn.addEventListener('blur', () => {
    switchBtn.style.outline = ''
  })

  header.append(h1, switchBtn)
  container.appendChild(header)

  let cardsOuter = document.createElement('div')
  cardsOuter.style.display = 'flex'
  cardsOuter.style.gap = '20px'
  cardsOuter.style.marginBottom = '20px'
  let cardsInner = document.createElement('div')
  cardsInner.style.flex = '1'
  cardsInner.style.display = 'flex'
  cardsInner.style.gap = '16px'

  for (let card of METRIC_CARDS) {
    let cardSelected = false
    let cardHovered = false
    let el = document.createElement('div')
    el.className = 'metric-card '
    el.tabIndex = 0
    el.style.backgroundColor = '#fff'
    el.style.transform = 'translateY(0)'
    el.style.transition = 'all 0.2s'
    el.style.padding = '20px'
    el.style.border = '1px solid #ddd'
    el.style.borderRadius = '8px'
    el.style.cursor = 'pointer'
    el.style.boxShadow = '0 2px 4px rgba(0,0,0,0.05)'

    let syncCardStyle = () => {
      el.className = `metric-card ${cardSelected ? 'selected' : ''}`
      el.style.backgroundColor = cardHovered ? '#f5f5f5' : '#fff'
      el.style.transform = cardHovered && !cardSelected ? 'translateY(-2px)' : 'translateY(0)'
      el.style.boxShadow = cardSelected ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)'
    }

    el.addEventListener('click', () => {
      cardSelected = !cardSelected
      syncCardStyle()
    })
    el.addEventListener('mouseenter', () => {
      cardHovered = true
      syncCardStyle()
    })
    el.addEventListener('mouseleave', () => {
      cardHovered = false
      syncCardStyle()
    })
    el.addEventListener('focus', () => {
      el.style.outline = '2px solid #222'
      el.style.outlineOffset = '2px'
    })
    el.addEventListener('blur', () => {
      el.style.outline = ''
    })

    let labelEl = document.createElement('div')
    labelEl.style.fontSize = '14px'
    labelEl.style.color = '#666'
    labelEl.style.marginBottom = '8px'
    labelEl.textContent = card.label

    let valEl = document.createElement('div')
    valEl.style.fontSize = '24px'
    valEl.style.fontWeight = 'bold'
    valEl.style.marginBottom = '4px'
    valEl.textContent = card.value

    let changeEl = document.createElement('div')
    changeEl.style.fontSize = '12px'
    changeEl.style.color = card.change.startsWith('+') ? '#28a745' : '#dc3545'
    changeEl.textContent = card.change

    el.append(labelEl, valEl, changeEl)
    cardsInner.appendChild(el)
  }
  cardsOuter.appendChild(cardsInner)
  container.appendChild(cardsOuter)

  let grid = document.createElement('div')
  grid.style.display = 'grid'
  grid.style.gridTemplateColumns = '1fr 1fr'
  grid.style.gap = '20px'
  grid.style.marginBottom = '20px'

  let chartBox = document.createElement('div')
  chartBox.style.padding = '20px'
  chartBox.style.backgroundColor = '#fff'
  chartBox.style.border = '1px solid #ddd'
  chartBox.style.borderRadius = '8px'

  let chartTitle = document.createElement('h3')
  chartTitle.style.marginTop = '0'
  chartTitle.style.marginBottom = '16px'
  chartTitle.textContent = 'Sales Performance'

  let chartRow = document.createElement('div')
  chartRow.style.display = 'flex'
  chartRow.style.alignItems = 'flex-end'
  chartRow.style.justifyContent = 'space-around'
  chartRow.style.height = '200px'
  chartRow.style.padding = '20px 0'

  for (let value of CHART_DATA) {
    let bar = document.createElement('div')
    bar.className = 'chart-bar'
    bar.tabIndex = 0
    bar.style.height = `${value}%`
    bar.style.backgroundColor = '#337ab7'
    bar.style.width = '30px'
    bar.style.margin = '0 2px'
    bar.style.cursor = 'pointer'
    bar.style.transition = 'all 0.2s'
    bar.style.opacity = '1'
    bar.style.transform = 'scaleY(1)'
    bar.addEventListener('mouseenter', () => {
      bar.style.backgroundColor = '#286090'
      bar.style.opacity = '0.9'
      bar.style.transform = 'scaleY(1.1)'
    })
    bar.addEventListener('mouseleave', () => {
      bar.style.backgroundColor = '#337ab7'
      bar.style.opacity = '1'
      bar.style.transform = 'scaleY(1)'
    })
    bar.addEventListener('focus', () => {
      bar.style.outline = '2px solid #222'
      bar.style.outlineOffset = '2px'
    })
    bar.addEventListener('blur', () => {
      bar.style.outline = ''
    })
    chartRow.appendChild(bar)
  }
  chartBox.append(chartTitle, chartRow)

  let actBox = document.createElement('div')
  actBox.style.padding = '20px'
  actBox.style.backgroundColor = '#fff'
  actBox.style.border = '1px solid #ddd'
  actBox.style.borderRadius = '8px'

  let actTitle = document.createElement('h3')
  actTitle.style.marginTop = '0'
  actTitle.style.marginBottom = '16px'
  actTitle.textContent = 'Recent Activity'

  let actList = document.createElement('ul')
  actList.style.listStyle = 'none'
  actList.style.padding = '0'
  actList.style.margin = '0'
  actList.style.maxHeight = '200px'
  actList.style.overflowY = 'auto'

  for (let activity of ACTIVITIES) {
    let read = false
    let hovered = false
    let li = document.createElement('li')
    li.className = 'activity-item '
    li.style.padding = '12px'
    li.style.borderBottom = '1px solid #eee'
    li.style.cursor = 'pointer'
    li.style.backgroundColor = '#fff'
    li.style.display = 'flex'
    li.style.alignItems = 'center'
    li.style.gap = '12px'

    let badge = document.createElement('span')
    badge.style.width = '32px'
    badge.style.height = '32px'
    badge.style.borderRadius = '50%'
    badge.style.backgroundColor = '#337ab7'
    badge.style.color = '#fff'
    badge.style.display = 'flex'
    badge.style.alignItems = 'center'
    badge.style.justifyContent = 'center'
    badge.style.fontWeight = 'bold'
    badge.textContent = activity.icon

    let textWrap = document.createElement('div')
    textWrap.style.flex = '1'
    let titleEl = document.createElement('div')
    titleEl.style.fontWeight = 'bold'
    titleEl.textContent = activity.title
    let timeEl = document.createElement('div')
    timeEl.style.fontSize = '12px'
    timeEl.style.color = '#666'
    timeEl.textContent = activity.time
    textWrap.append(titleEl, timeEl)

    let syncActivity = () => {
      li.className = `activity-item ${read ? 'read' : ''}`
      li.style.backgroundColor = hovered ? '#f5f5f5' : read ? 'rgba(245, 245, 245, 0.6)' : '#fff'
      titleEl.style.fontWeight = read ? 'normal' : 'bold'
    }

    li.addEventListener('click', () => {
      read = !read
      syncActivity()
    })
    li.addEventListener('mouseenter', () => {
      hovered = true
      syncActivity()
    })
    li.addEventListener('mouseleave', () => {
      hovered = false
      syncActivity()
    })

    li.append(badge, textWrap)
    actList.appendChild(li)
  }
  actBox.append(actTitle, actList)
  grid.append(chartBox, actBox)
  container.appendChild(grid)

  let tableSection = document.createElement('div')
  tableSection.style.marginBottom = '20px'

  let toolbar = document.createElement('div')
  toolbar.style.display = 'flex'
  toolbar.style.justifyContent = 'space-between'
  toolbar.style.alignItems = 'center'
  toolbar.style.marginBottom = '12px'

  let toolbarLeft = document.createElement('div')
  toolbarLeft.style.display = 'flex'
  toolbarLeft.style.alignItems = 'center'
  toolbarLeft.style.gap = '12px'

  let itemsHeading = document.createElement('h3')
  itemsHeading.style.margin = '0'
  itemsHeading.textContent = 'Dashboard Items'

  let sortAscBtn = document.createElement('button')
  sortAscBtn.id = 'sortDashboardAsc'
  sortAscBtn.className = 'btn btn-primary'
  sortAscBtn.type = 'button'
  sortAscBtn.textContent = 'Sort ↑'
  sortAscBtn.style.padding = '4px 8px'
  sortAscBtn.style.fontSize = '12px'

  let sortDescBtn = document.createElement('button')
  sortDescBtn.id = 'sortDashboardDesc'
  sortDescBtn.className = 'btn btn-primary'
  sortDescBtn.type = 'button'
  sortDescBtn.textContent = 'Sort ↓'
  sortDescBtn.style.padding = '4px 8px'
  sortDescBtn.style.fontSize = '12px'

  toolbarLeft.append(itemsHeading, sortAscBtn, sortDescBtn)

  let searchInput = document.createElement('input')
  searchInput.type = 'text'
  searchInput.placeholder = 'Search...'
  searchInput.style.padding = '8px 12px'
  searchInput.style.border = '1px solid #ddd'
  searchInput.style.borderRadius = '4px'
  searchInput.style.fontSize = '14px'
  searchInput.style.width = '300px'
  searchInput.style.outline = 'none'
  searchInput.style.outlineOffset = '2px'
  let searchQuery = ''
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value
  })
  searchInput.addEventListener('focus', () => {
    searchInput.style.border = '1px solid #337ab7'
    searchInput.style.outline = '2px solid #337ab7'
  })
  searchInput.addEventListener('blur', () => {
    searchInput.style.border = '1px solid #ddd'
    searchInput.style.outline = 'none'
  })

  toolbar.append(toolbarLeft, searchInput)
  tableSection.appendChild(toolbar)

  let tableCard = document.createElement('div')
  tableCard.style.backgroundColor = '#fff'
  tableCard.style.border = '1px solid #ddd'
  tableCard.style.borderRadius = '8px'
  tableCard.style.overflow = 'hidden'

  let table = document.createElement('table')
  table.style.width = '100%'
  table.style.borderCollapse = 'collapse'
  let thead = document.createElement('thead')
  let headTr = document.createElement('tr')
  headTr.style.backgroundColor = '#f5f5f5'
  for (let col of ['ID', 'Label', 'Status', 'Value', 'Actions']) {
    let th = document.createElement('th')
    th.style.padding = '12px'
    th.style.textAlign = 'left'
    th.style.borderBottom = '2px solid #ddd'
    th.textContent = col
    headTr.appendChild(th)
  }
  thead.appendChild(headTr)

  let tbody = document.createElement('tbody')
  for (let row of dashboardRows) {
    let tr = document.createElement('tr')
    let rowSelected = false
    let rowHovered = false
    tr.style.backgroundColor = '#fff'
    tr.style.cursor = 'pointer'
    tr.addEventListener('click', () => {
      rowSelected = !rowSelected
      tr.className = rowSelected ? 'danger' : ''
    })
    tr.addEventListener('mouseenter', () => {
      rowHovered = true
      tr.style.backgroundColor = '#f5f5f5'
    })
    tr.addEventListener('mouseleave', () => {
      rowHovered = false
      tr.style.backgroundColor = rowHovered ? '#f5f5f5' : '#fff'
    })

    let tdId = document.createElement('td')
    tdId.style.padding = '12px'
    tdId.style.borderTop = '1px solid #ddd'
    tdId.textContent = String(row.id)

    let tdLabel = document.createElement('td')
    tdLabel.style.padding = '12px'
    tdLabel.style.borderTop = '1px solid #ddd'
    tdLabel.textContent = row.label

    let tdStatus = document.createElement('td')
    tdStatus.style.padding = '12px'
    tdStatus.style.borderTop = '1px solid #ddd'
    let statusSpan = document.createElement('span')
    statusSpan.style.color = '#28a745'
    statusSpan.textContent = 'Active'
    tdStatus.appendChild(statusSpan)

    let tdVal = document.createElement('td')
    tdVal.style.padding = '12px'
    tdVal.style.borderTop = '1px solid #ddd'
    tdVal.textContent = `$${(row.id * 10.5).toFixed(2)}`

    let tdActions = document.createElement('td')
    tdActions.style.padding = '12px'
    tdActions.style.borderTop = '1px solid #ddd'
    tdActions.appendChild(createDropdownMenu())

    tr.append(tdId, tdLabel, tdStatus, tdVal, tdActions)
    rowElements.set(row.id, tr)
    tbody.appendChild(tr)
  }

  function renderDashboardOrder(sorted: Row[]) {
    dashboardRows = sorted
    let frag = document.createDocumentFragment()
    for (let row of dashboardRows) {
      let tr = rowElements.get(row.id)
      if (tr) frag.appendChild(tr)
    }
    tbody.appendChild(frag)
  }

  sortAscBtn.addEventListener('click', () => {
    renderDashboardOrder(sortRows(dashboardRows, true))
  })
  sortDescBtn.addEventListener('click', () => {
    renderDashboardOrder(sortRows(dashboardRows, false))
  })

  table.append(thead, tbody)
  tableCard.appendChild(table)
  tableSection.appendChild(tableCard)
  container.appendChild(tableSection)

  let formBox = document.createElement('div')
  formBox.style.padding = '20px'
  formBox.style.backgroundColor = '#f9f9f9'
  formBox.style.borderRadius = '8px'

  let formTitle = document.createElement('h3')
  formTitle.style.marginTop = '0'
  formTitle.style.marginBottom = '16px'
  formTitle.textContent = 'Settings'
  formBox.appendChild(formTitle)

  let selectWrap = document.createElement('div')
  selectWrap.style.marginBottom = '16px'
  let selectLabel = document.createElement('label')
  selectLabel.style.display = 'block'
  selectLabel.style.marginBottom = '4px'
  selectLabel.style.fontSize = '14px'
  selectLabel.textContent = 'Select Option'
  let selectEl = document.createElement('select')
  selectEl.style.padding = '6px 12px'
  selectEl.style.border = '1px solid #ddd'
  selectEl.style.borderRadius = '4px'
  selectEl.style.fontSize = '14px'
  selectEl.style.width = '100%'
  for (let i = 1; i <= 4; i++) {
    let opt = document.createElement('option')
    opt.value = `option${i}`
    opt.textContent = `Option ${i}`
    selectEl.appendChild(opt)
  }
  let selectedOption = 'option1'
  selectEl.addEventListener('change', () => {
    selectedOption = selectEl.value
  })
  selectWrap.append(selectLabel, selectEl)
  formBox.appendChild(selectWrap)

  let checkboxState = CHECKBOX_LABELS.map(() => false)
  for (let idx = 0; idx < CHECKBOX_LABELS.length; idx++) {
    let rowDiv = document.createElement('div')
    rowDiv.style.marginBottom = '12px'
    rowDiv.style.display = 'flex'
    rowDiv.style.alignItems = 'center'
    rowDiv.style.gap = '8px'
    let cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.id = `checkbox-${idx}`
    cb.addEventListener('change', () => {
      checkboxState[idx] = cb.checked
    })
    let lbl = document.createElement('label')
    lbl.htmlFor = `checkbox-${idx}`
    lbl.style.fontSize = '14px'
    lbl.style.cursor = 'pointer'
    lbl.textContent = CHECKBOX_LABELS[idx]
    rowDiv.append(cb, lbl)
    formBox.appendChild(rowDiv)
  }

  let radioWrap = document.createElement('div')
  radioWrap.style.marginBottom = '16px'
  let radioValue = 'radio1'
  for (let idx = 0; idx < RADIO_LABELS.length; idx++) {
    let lbl = document.createElement('label')
    lbl.style.display = 'block'
    lbl.style.marginBottom = '8px'
    lbl.style.cursor = 'pointer'
    let radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'radio-group'
    radio.value = `radio${idx + 1}`
    radio.checked = idx === 0
    radio.style.marginRight = '8px'
    radio.addEventListener('change', () => {
      if (radio.checked) radioValue = radio.value
    })
    lbl.append(radio, document.createTextNode(RADIO_LABELS[idx]))
    radioWrap.appendChild(lbl)
  }
  formBox.appendChild(radioWrap)

  let toggleWrap = document.createElement('div')
  toggleWrap.style.marginBottom = '16px'
  let toggleTitle = document.createElement('label')
  toggleTitle.style.display = 'block'
  toggleTitle.style.marginBottom = '4px'
  toggleTitle.style.fontSize = '14px'
  toggleTitle.textContent = 'Toggle Switch'
  let toggleLabel = document.createElement('label')
  toggleLabel.style.display = 'inline-block'
  toggleLabel.style.position = 'relative'
  toggleLabel.style.width = '50px'
  toggleLabel.style.height = '24px'
  toggleLabel.style.cursor = 'pointer'
  let toggleInput = document.createElement('input')
  toggleInput.type = 'checkbox'
  toggleInput.style.opacity = '0'
  toggleInput.style.width = '0'
  toggleInput.style.height = '0'
  let track = document.createElement('span')
  track.style.position = 'absolute'
  track.style.top = '0'
  track.style.left = '0'
  track.style.right = '0'
  track.style.bottom = '0'
  track.style.backgroundColor = '#ccc'
  track.style.borderRadius = '24px'
  track.style.transition = 'background-color 0.3s'
  let knob = document.createElement('span')
  knob.style.position = 'absolute'
  knob.style.height = '18px'
  knob.style.width = '18px'
  knob.style.left = '3px'
  knob.style.bottom = '3px'
  knob.style.backgroundColor = '#fff'
  knob.style.borderRadius = '50%'
  knob.style.transition = 'transform 0.3s'
  knob.style.transform = 'translateX(0)'
  toggleInput.addEventListener('change', () => {
    track.style.backgroundColor = toggleInput.checked ? '#337ab7' : '#ccc'
    knob.style.transform = toggleInput.checked ? 'translateX(26px)' : 'translateX(0)'
  })
  track.appendChild(knob)
  toggleLabel.append(toggleInput, track)
  toggleWrap.append(toggleTitle, toggleLabel)
  formBox.appendChild(toggleWrap)

  let progressWrap = document.createElement('div')
  let progressLabel = document.createElement('label')
  progressLabel.style.display = 'block'
  progressLabel.style.marginBottom = '4px'
  progressLabel.style.fontSize = '14px'
  progressLabel.textContent = 'Progress Bar'
  let progressBarBg = document.createElement('div')
  progressBarBg.style.width = '100%'
  progressBarBg.style.height = '24px'
  progressBarBg.style.backgroundColor = '#eee'
  progressBarBg.style.borderRadius = '4px'
  progressBarBg.style.overflow = 'hidden'
  progressBarBg.style.position = 'relative'
  let progressFill = document.createElement('div')
  progressFill.style.width = '45%'
  progressFill.style.height = '100%'
  progressFill.style.backgroundColor = '#337ab7'
  progressFill.style.transition = 'width 0.3s'
  progressFill.style.display = 'flex'
  progressFill.style.alignItems = 'center'
  progressFill.style.justifyContent = 'center'
  progressFill.style.color = '#fff'
  progressFill.style.fontSize = '12px'
  progressFill.textContent = '45%'
  progressBarBg.appendChild(progressFill)
  progressWrap.append(progressLabel, progressBarBg)
  formBox.appendChild(progressWrap)

  container.appendChild(formBox)
  return container
}

function mountApp() {
  let rows: Row[] = []
  let selectedId: number | null = null
  let selectedRowEl: HTMLTableRowElement | null = null
  let rowMap = new Map<number, TableRowEntry>()

  let container = document.createElement('div')
  container.className = 'container'

  let jumbotron = document.createElement('div')
  jumbotron.className = 'jumbotron'
  let outerRow = document.createElement('div')
  outerRow.className = 'row'
  let leftCol = document.createElement('div')
  leftCol.className = 'col-md-6'
  let h1 = document.createElement('h1')
  h1.textContent = 'Vanilla JS'
  leftCol.appendChild(h1)

  let rightCol = document.createElement('div')
  rightCol.className = 'col-md-6'
  let btnRow = document.createElement('div')
  btnRow.className = 'row'

  function addButton(id: string, text: string, handler: () => void) {
    let col = document.createElement('div')
    col.className = 'col-sm-6 smallpad'
    let btn = document.createElement('button')
    btn.id = id
    btn.className = 'btn btn-primary btn-block'
    btn.type = 'button'
    btn.textContent = text
    btn.addEventListener('click', handler)
    col.appendChild(btn)
    btnRow.appendChild(col)
  }

  let table = document.createElement('table')
  table.className = 'table table-hover table-striped test-data'
  let tbody = document.createElement('tbody')
  table.appendChild(tbody)

  let preload = document.createElement('span')
  preload.className = 'preloadicon glyphicon glyphicon-remove'
  preload.setAttribute('aria-hidden', 'true')

  function createRowEntry(row: Row): TableRowEntry {
    let tr = ROW_TEMPLATE.cloneNode(true) as HTMLTableRowElement
    let tdId = tr.children[0] as HTMLTableCellElement
    let tdLabel = tr.children[1] as HTMLTableCellElement
    let tdRemove = tr.children[2] as HTMLTableCellElement

    tdId.textContent = String(row.id)
    let aLabel = tdLabel.firstElementChild as HTMLAnchorElement
    let labelText = aLabel.firstChild as Text
    labelText.nodeValue = row.label
    aLabel.addEventListener('click', (event) => {
      event.preventDefault()
      selectRow(row.id)
    })

    let aRemove = tdRemove.firstElementChild as HTMLAnchorElement
    aRemove.addEventListener('click', (event) => {
      event.preventDefault()
      removeRow(row.id)
    })

    return { tr, labelText }
  }

  function selectRow(id: number) {
    if (selectedId === id) return
    if (selectedRowEl) {
      selectedRowEl.className = ''
    }
    selectedId = id
    let entry = rowMap.get(id)
    if (entry) {
      entry.tr.className = 'danger'
      selectedRowEl = entry.tr
    } else {
      selectedRowEl = null
    }
  }

  function removeRow(id: number) {
    let entry = rowMap.get(id)
    if (entry) {
      entry.tr.remove()
      rowMap.delete(id)
      if (selectedId === id) {
        selectedId = null
        selectedRowEl = null
      }
    }
    rows = remove(rows, id)
  }

  function replaceAllRows(nextRows: Row[]) {
    rows = nextRows
    selectedId = null
    selectedRowEl = null
    rowMap.clear()
    let frag = document.createDocumentFragment()
    for (let i = 0; i < rows.length; i++) {
      let row = rows[i]
      let entry = createRowEntry(row)
      rowMap.set(row.id, entry)
      frag.appendChild(entry.tr)
    }
    tbody.replaceChildren(frag)
  }

  addButton('run', 'Create 1,000 rows', () => {
    replaceAllRows(get1000Rows())
  })

  addButton('runlots', 'Create 10,000 rows', () => {
    replaceAllRows(get10000Rows())
  })

  addButton('add', 'Append 1,000 rows', () => {
    let added = get1000Rows()
    rows = [...rows, ...added]
    let frag = document.createDocumentFragment()
    for (let i = 0; i < added.length; i++) {
      let row = added[i]
      let entry = createRowEntry(row)
      rowMap.set(row.id, entry)
      frag.appendChild(entry.tr)
    }
    tbody.appendChild(frag)
  })

  addButton('update', 'Update every 10th row', () => {
    rows = updatedEvery10thRow(rows)
    for (let i = 0; i < rows.length; i += 10) {
      let row = rows[i]
      let entry = rowMap.get(row.id)
      if (entry) {
        entry.labelText.nodeValue = row.label
      }
    }
  })

  addButton('clear', 'Clear', () => {
    rows = []
    selectedId = null
    selectedRowEl = null
    rowMap.clear()
    tbody.textContent = ''
  })

  addButton('swaprows', 'Swap Rows', () => {
    if (rows.length > 998) {
      rows = swapRows(rows)
      let rowA = rowMap.get(rows[1].id)!.tr
      let rowB = rowMap.get(rows[998].id)!.tr
      let afterA = rowA.nextSibling
      let afterB = rowB.nextSibling
      tbody.insertBefore(rowB, afterA)
      tbody.insertBefore(rowA, afterB)
    }
  })

  addButton('sortasc', 'Sort Ascending', () => {
    rows = sortRows(rows, true)
    let frag = document.createDocumentFragment()
    for (let i = 0; i < rows.length; i++) {
      let entry = rowMap.get(rows[i].id)
      if (entry) frag.appendChild(entry.tr)
    }
    tbody.appendChild(frag)
  })

  addButton('sortdesc', 'Sort Descending', () => {
    rows = sortRows(rows, false)
    let frag = document.createDocumentFragment()
    for (let i = 0; i < rows.length; i++) {
      let entry = rowMap.get(rows[i].id)
      if (entry) frag.appendChild(entry.tr)
    }
    tbody.appendChild(frag)
  })

  addButton('switchToDashboard', 'Switch to Dashboard', () => {
    let dashboardEl = createDashboardView(() => {
      mountApp()
    })
    appRoot.replaceChildren(dashboardEl)
  })

  rightCol.appendChild(btnRow)
  outerRow.append(leftCol, rightCol)
  jumbotron.appendChild(outerRow)
  container.append(jumbotron, table, preload)
  appRoot.replaceChildren(container)
}

mountApp()
