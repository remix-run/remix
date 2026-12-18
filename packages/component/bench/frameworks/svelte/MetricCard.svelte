<script>
  let { label, value, change } = $props()
  let selected = $state(false)
  let hovered = $state(false)
</script>

<div
  class={`metric-card ${selected ? 'selected' : ''}`}
  onclick={() => (selected = !selected)}
  onmouseenter={() => (hovered = true)}
  onmouseleave={() => (hovered = false)}
  onfocus={(e) => {
    e.currentTarget.style.outline = '2px solid #222'
    e.currentTarget.style.outlineOffset = '2px'
  }}
  onblur={(e) => {
    e.currentTarget.style.outline = ''
  }}
  tabindex={0}
  style:background-color={hovered ? '#f5f5f5' : '#fff'}
  style:transform={hovered && !selected ? 'translateY(-2px)' : 'translateY(0)'}
  style:transition="all 0.2s"
  style:padding="20px"
  style:border="1px solid #ddd"
  style:border-radius="8px"
  style:cursor="pointer"
  style:box-shadow={selected ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)'}
>
  <div style="font-size: 14px; color: #666; margin-bottom: 8px">{label}</div>
  <div style="font-size: 24px; font-weight: bold; margin-bottom: 4px">{value}</div>
  <div style:font-size="12px" style:color={change.startsWith('+') ? '#28a745' : '#dc3545'}>
    {change}
  </div>
</div>
