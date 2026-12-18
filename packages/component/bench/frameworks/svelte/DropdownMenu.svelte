<script>
  import { DROPDOWN_ACTIONS } from '../shared.ts'
  let { rowId: _rowId } = $props()
  let open = $state(false)
  let hovered = $state(false)
</script>

<div style="position: relative; display: inline-block">
  <button
    class="btn btn-primary"
    onclick={(e) => {
      e.stopPropagation()
      open = !open
    }}
    onmouseenter={() => (hovered = true)}
    onmouseleave={() => (hovered = false)}
    onfocus={(e) => {
      e.currentTarget.style.outline = '2px solid #222'
      e.currentTarget.style.outlineOffset = '2px'
    }}
    onblur={(e) => {
      e.currentTarget.style.outline = ''
    }}
    style:padding="4px 8px"
    style:font-size="12px"
    style:background-color={hovered ? '#286090' : '#337ab7'}
  >
    ⋮
  </button>
  {#if open}
    <div
      style="position: absolute; top: 100%; right: 0; background-color: #fff; border: 1px solid #ddd; border-radius: 4px; box-shadow: 0 4px 8px rgba(0,0,0,0.1); z-index: 1000; min-width: 150px; margin-top: 4px"
      onmouseleave={() => (open = false)}
    >
      {#each DROPDOWN_ACTIONS as action, idx (idx)}
        <div
          onclick={(e) => {
            e.stopPropagation()
            open = false
          }}
          onmouseenter={(e) => {
            e.currentTarget.style.backgroundColor = '#f5f5f5'
          }}
          onmouseleave={(e) => {
            e.currentTarget.style.backgroundColor = '#fff'
          }}
          style:padding="8px 12px"
          style:cursor="pointer"
          style:border-bottom={idx < DROPDOWN_ACTIONS.length - 1 ? '1px solid #eee' : 'none'}
        >
          {action}
        </div>
      {/each}
    </div>
  {/if}
</div>
