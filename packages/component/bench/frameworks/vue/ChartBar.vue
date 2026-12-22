<script setup>
import { ref } from 'vue'

defineProps({
  value: Number,
  index: Number,
})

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
    class="chart-bar"
    tabindex="0"
    :style="{
      height: `${value}%`,
      backgroundColor: hovered ? '#286090' : '#337ab7',
      width: '30px',
      margin: '0 2px',
      cursor: 'pointer',
      transition: 'all 0.2s',
      opacity: hovered ? 0.9 : 1,
      transform: hovered ? 'scaleY(1.1)' : 'scaleY(1)',
    }"
    @click="() => {}"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focus="onFocus"
    @blur="onBlur"
  ></div>
</template>
