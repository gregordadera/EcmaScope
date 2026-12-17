<!-- @plugins ./plugin.js -->
<!-- @lib ../../outside -->
<!-- @typesRoot ../../outside -->
<script setup lang="ts">
import Plain from "./Plain.vue";
const count = 1;
function add() { return count + 1; }
</script>

<template>
  <Plain :value="count" @click="add" />
</template>
