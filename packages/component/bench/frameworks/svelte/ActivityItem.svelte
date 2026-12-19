<script>
  let { title, time, icon } = $props()
  let read = $state(false)
  let hovered = $state(false)
</script>

<li
  class={`activity-item ${read ? 'read' : ''}`}
  onclick={() => (read = !read)}
  onmouseenter={() => (hovered = true)}
  onmouseleave={() => (hovered = false)}
  style:padding="12px"
  style:border-bottom="1px solid #eee"
  style:cursor="pointer"
  style:background-color={hovered ? '#f5f5f5' : read ? 'rgba(245, 245, 245, 0.6)' : '#fff'}
  style:display="flex"
  style:align-items="center"
  style:gap="12px"
>
  <span
    style="width: 32px; height: 32px; border-radius: 50%; background-color: #337ab7; color: #fff; display: flex; align-items: center; justify-content: center; font-weight: bold"
  >
    {icon}
  </span>
  <div style="flex: 1">
    <div style:font-weight={read ? 'normal' : 'bold'}>{title}</div>
    <div style="font-size: 12px; color: #666">{time}</div>
  </div>
</li>
