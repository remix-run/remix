<script setup>
import { ref } from 'vue'
import DropdownMenu from './DropdownMenu.vue'

defineProps({
  row: Object,
})

let hovered = ref(false)
let selected = ref(false)
</script>

<template>
  <tr
    :class="selected ? 'danger' : ''"
    :style="{
      backgroundColor: hovered ? '#f5f5f5' : '#fff',
      cursor: 'pointer',
    }"
    @click="selected = !selected"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
  >
    <td style="padding: 12px; border-top: 1px solid #ddd">{{ row.id }}</td>
    <td style="padding: 12px; border-top: 1px solid #ddd">{{ row.label }}</td>
    <td style="padding: 12px; border-top: 1px solid #ddd">
      <span style="color: #28a745">Active</span>
    </td>
    <td style="padding: 12px; border-top: 1px solid #ddd">${{ (row.id * 10.5).toFixed(2) }}</td>
    <td style="padding: 12px; border-top: 1px solid #ddd">
      <DropdownMenu :row-id="row.id" />
    </td>
  </tr>
</template>
