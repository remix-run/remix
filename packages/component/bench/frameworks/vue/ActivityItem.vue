<script setup>
import { ref } from 'vue'

defineProps({
  id: Number,
  title: String,
  time: String,
  icon: String,
})

let read = ref(false)
let hovered = ref(false)
</script>

<template>
  <li
    :class="`activity-item ${read ? 'read' : ''}`"
    :style="{
      padding: '12px',
      borderBottom: '1px solid #eee',
      cursor: 'pointer',
      backgroundColor: hovered ? '#f5f5f5' : read ? 'rgba(245, 245, 245, 0.6)' : '#fff',
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
    }"
    @click="read = !read"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <span
      style="
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background-color: #337ab7;
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: bold;
      "
    >
      {{ icon }}
    </span>
    <div style="flex: 1">
      <div :style="{ fontWeight: read ? 'normal' : 'bold' }">{{ title }}</div>
      <div style="font-size: 12px; color: #666">{{ time }}</div>
    </div>
  </li>
</template>
