<script setup>
import { ref } from 'vue'

defineProps({
  id: Number,
  label: String,
  value: String,
  change: String,
})

let selected = ref(false)
let hovered = ref(false)

function onFocus(e) {
  e.currentTarget.style.outline = '2px solid #222'
  e.currentTarget.style.outlineOffset = '2px'
}

function onBlur(e) {
  e.currentTarget.style.outline = ''
}
</script>

<template>
  <div
    :class="`metric-card ${selected ? 'selected' : ''}`"
    tabindex="0"
    :style="{
      backgroundColor: hovered ? '#f5f5f5' : '#fff',
      transform: hovered && !selected ? 'translateY(-2px)' : 'translateY(0)',
      transition: 'all 0.2s',
      padding: '20px',
      border: '1px solid #ddd',
      borderRadius: '8px',
      cursor: 'pointer',
      boxShadow: selected ? '0 4px 8px rgba(0,0,0,0.1)' : '0 2px 4px rgba(0,0,0,0.05)',
    }"
    @click="selected = !selected"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focus="onFocus"
    @blur="onBlur"
  >
    <div style="font-size: 14px; color: #666; margin-bottom: 8px">{{ label }}</div>
    <div style="font-size: 24px; font-weight: bold; margin-bottom: 4px">{{ value }}</div>
    <div :style="{ fontSize: '12px', color: change.startsWith('+') ? '#28a745' : '#dc3545' }">
      {{ change }}
    </div>
  </div>
</template>
