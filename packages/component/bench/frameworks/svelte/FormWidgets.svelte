<script>
  import { CHECKBOX_LABELS, RADIO_LABELS } from '../shared.ts'
  let selectValue = $state('option1')
  let checkboxValues = $state(new Set())
  let radioValue = $state('radio1')
  let toggleValue = $state(false)
  let progressValue = 45
</script>

<div style="padding: 20px; background-color: #f9f9f9; border-radius: 8px">
  <h3 style="margin-top: 0; margin-bottom: 16px">Settings</h3>
  <div style="margin-bottom: 16px">
    <label style="display: block; margin-bottom: 4px; font-size: 14px">Select Option</label>
    <select
      bind:value={selectValue}
      onfocus={(e) => {
        e.currentTarget.style.borderColor = '#337ab7'
        e.currentTarget.style.outline = '2px solid #337ab7'
        e.currentTarget.style.outlineOffset = '2px'
      }}
      onblur={(e) => {
        e.currentTarget.style.borderColor = '#ddd'
        e.currentTarget.style.outline = 'none'
      }}
      style="padding: 6px 12px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px; width: 100%"
    >
      <option value="option1">Option 1</option>
      <option value="option2">Option 2</option>
      <option value="option3">Option 3</option>
      <option value="option4">Option 4</option>
    </select>
  </div>
  {#each CHECKBOX_LABELS as label, idx (idx)}
    <div style="margin-bottom: 12px; display: flex; align-items: center; gap: 8px">
      <input
        type="checkbox"
        id={`checkbox-${idx}`}
        checked={checkboxValues.has(`checkbox-${idx}`)}
        onchange={(e) => {
          let next = new Set(checkboxValues)
          if (e.currentTarget.checked) {
            next.add(`checkbox-${idx}`)
          } else {
            next.delete(`checkbox-${idx}`)
          }
          checkboxValues = next
        }}
        onfocus={(e) => {
          e.currentTarget.style.outline = '2px solid #337ab7'
          e.currentTarget.style.outlineOffset = '2px'
        }}
        onblur={(e) => {
          e.currentTarget.style.outline = ''
        }}
      />
      <label for={`checkbox-${idx}`} style="font-size: 14px; cursor: pointer">{label}</label>
    </div>
  {/each}
  <div style="margin-bottom: 16px">
    {#each RADIO_LABELS as label, idx (idx)}
      <label style="display: block; margin-bottom: 8px; cursor: pointer">
        <input
          type="radio"
          name="radio-group"
          value={`radio${idx + 1}`}
          checked={radioValue === `radio${idx + 1}`}
          onchange={(e) => (radioValue = e.currentTarget.value)}
          onfocus={(e) => {
            e.currentTarget.style.outline = '2px solid #337ab7'
            e.currentTarget.style.outlineOffset = '2px'
          }}
          onblur={(e) => {
            e.currentTarget.style.outline = ''
          }}
          style="margin-right: 8px"
        />
        {label}
      </label>
    {/each}
  </div>
  <div style="margin-bottom: 16px">
    <label style="display: block; margin-bottom: 4px; font-size: 14px">Toggle Switch</label>
    <label style="display: inline-block; position: relative; width: 50px; height: 24px; cursor: pointer">
      <input
        type="checkbox"
        bind:checked={toggleValue}
        onfocus={(e) => {
          e.currentTarget.style.outline = '2px solid #222'
          e.currentTarget.style.outlineOffset = '2px'
        }}
        onblur={(e) => {
          e.currentTarget.style.outline = ''
        }}
        style="opacity: 0; width: 0; height: 0"
      />
      <span
        style:position="absolute"
        style:top="0"
        style:left="0"
        style:right="0"
        style:bottom="0"
        style:background-color={toggleValue ? '#337ab7' : '#ccc'}
        style:border-radius="24px"
        style:transition="background-color 0.3s"
      >
        <span
          style:position="absolute"
          style:content='""'
          style:height="18px"
          style:width="18px"
          style:left="3px"
          style:bottom="3px"
          style:background-color="#fff"
          style:border-radius="50%"
          style:transition="transform 0.3s"
          style:transform={toggleValue ? 'translateX(26px)' : 'translateX(0)'}
        ></span>
      </span>
    </label>
  </div>
  <div>
    <label style="display: block; margin-bottom: 4px; font-size: 14px">Progress Bar</label>
    <div style="width: 100%; height: 24px; background-color: #eee; border-radius: 4px; overflow: hidden; position: relative">
      <div
        style:width={`${progressValue}%`}
        style:height="100%"
        style:background-color="#337ab7"
        style:transition="width 0.3s"
        style:display="flex"
        style:align-items="center"
        style:justify-content="center"
        style:color="#fff"
        style:font-size="12px"
      >
        {progressValue}%
      </div>
    </div>
  </div>
</div>
