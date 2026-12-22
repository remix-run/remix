<script>
  let { value } = $props()
  let hovered = $state(false)
</script>

<div
  class="chart-bar"
  style:height={`${value}%`}
  style:background-color={hovered ? '#286090' : '#337ab7'}
  style:width="30px"
  style:margin="0 2px"
  style:cursor="pointer"
  style:transition="all 0.2s"
  style:opacity={hovered ? 0.9 : 1}
  style:transform={hovered ? 'scaleY(1.1)' : 'scaleY(1)'}
  onclick={() => {}}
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
></div>
