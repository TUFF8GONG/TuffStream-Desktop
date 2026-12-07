<script lang="ts">
  import { app, active, persist, removeAccount } from './lib/store.svelte';
  import { t } from './lib/api';
  import Login from './lib/Login.svelte';
  import Library from './lib/Library.svelte';

  let adding = $state(false);
  let acc = $derived(active());

  $effect(() => {
    document.documentElement.dataset.theme = app.theme;
    document.documentElement.classList.toggle('reduce', app.reduceGlass);
    persist();
  });
</script>

{#if !acc || adding}
  <Login oncancel={acc ? () => (adding = false) : undefined} ondone={() => (adding = false)} />
{:else}
  {#key acc.id}
    <Library {acc} onadd={() => (adding = true)} onremove={() => removeAccount(acc.id)} />
  {/key}
{/if}
