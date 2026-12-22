<script>
  import DropdownMenu from './DropdownMenu.svelte'
  let { row } = $props()
  let hovered = $state(false)
  let selected = $state(false)
</script>

<tr
  class={selected ? 'danger' : ''}
  onclick={() => (selected = !selected)}
  onmouseenter={() => (hovered = true)}
  onmouseleave={() => (hovered = false)}
  style:background-color={hovered ? '#f5f5f5' : '#fff'}
  style:cursor="pointer"
>
  <td style="padding: 12px; border-top: 1px solid #ddd">{row.id}</td>
  <td style="padding: 12px; border-top: 1px solid #ddd">{row.label}</td>
  <td style="padding: 12px; border-top: 1px solid #ddd">
    <span style="color: #28a745">Active</span>
  </td>
  <td style="padding: 12px; border-top: 1px solid #ddd">${(row.id * 10.5).toFixed(2)}</td>
  <td style="padding: 12px; border-top: 1px solid #ddd">
    <DropdownMenu rowId={row.id} />
  </td>
</tr>
