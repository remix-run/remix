<script>
  let value = $state('')
  let focused = $state(false)
</script>

<input
  type="text"
  placeholder="Search..."
  bind:value
  onfocus={() => (focused = true)}
  onblur={() => (focused = false)}
  style:padding="8px 12px"
  style:border={`1px solid ${focused ? '#337ab7' : '#ddd'}`}
  style:border-radius="4px"
  style:font-size="14px"
  style:width="300px"
  style:outline={focused ? '2px solid #337ab7' : 'none'}
  style:outline-offset="2px"
/>
