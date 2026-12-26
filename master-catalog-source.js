(()=>{
  const staticUrl=new URL('./catalog/master-catalog.json',document.baseURI);
  const localApiUrl=new URL('/api/local-catalog-admin/catalog',location.origin);
  async function readCatalog(url){
    const response=await fetch(url,{cache:'no-store',credentials:'same-origin',headers:{Accept:'application/json'}});
    if(!response.ok)throw Object.assign(new Error('Master Catalog data could not be loaded.'),{status:response.status});
    const data=await response.json();
    if(data?.schemaVersion!==1||!Array.isArray(data.entries))throw new Error('Master Catalog data has an unsupported format.');
    return data;
  }
  // v599 egress fix: fetch the online catalog once per session instead of
  // on every Master Catalog open / default-artwork refresh. Invalidated
  // when catalog management reports an update.
  let onlineCatalogCache=null,onlineCatalogPromise=null;
  window.addEventListener('archive:master-catalog-updated',()=>{onlineCatalogCache=null;onlineCatalogPromise=null});
  async function readOnlineCatalog(){
    if(onlineCatalogCache)return onlineCatalogCache;
    if(onlineCatalogPromise)return onlineCatalogPromise;
    onlineCatalogPromise=(async()=>{const entries=await fetchOnlineCatalog();onlineCatalogCache=entries;return entries})()
      .finally(()=>{onlineCatalogPromise=null});
    return onlineCatalogPromise;
  }
  async function fetchOnlineCatalog(){
    // Online Master Catalog lives in Supabase catalog_entries; the row's
    // data jsonb is the catalog record (including its franchise name).
    const rows=[];const pageSize=1000;
    for(let from=0;;from+=pageSize){
      const page=await window.archiveOnline.restRequest(
        'catalog_entries?select=id,collection,title,data,artwork_url,status&status=eq.published&order=title.asc',
        {headers:{Range:`${from}-${from+pageSize-1}`}});
      if(!Array.isArray(page))throw new Error('The online Master Catalog returned an unsupported format.');
      rows.push(...page);
      if(page.length<pageSize)break;
    }
    return rows.map(row=>{
      const data=(row&&typeof row.data==='object'&&row.data)||{};
      const entry={...data,catalogId:String(row.id||data.catalogId||''),
        collectionId:String(row.collection||data.collectionId||''),
        title:String(row.title||data.title||''),
        franchise:String(data.franchise||data.franchiseName||'').trim(),
        published:true};
      entry.artwork={cover:null,homeFeature:null,...(data.artwork||{})};
      if(row.artwork_url)entry.artwork.cover=row.artwork_url;
      return entry;
    }).filter(entry=>entry.catalogId&&entry.title);
  }
  window.archiveMasterCatalogDataSource=Object.freeze({
    async listEntries(){
      if(window.archiveOnline?.enabled?.()===true&&typeof window.archiveOnline.restRequest==='function'){
        try{return{available:true,entries:await readOnlineCatalog()}}
        catch(error){console.warn('Online Master Catalog could not be loaded; falling back to bundled catalog.',error?.message||error)}
      }
      let data;
      try{data=await readCatalog(localApiUrl.href)}
      catch(error){if(error?.status>=500)throw error;data=await readCatalog(staticUrl.href)}
      return{available:true,entries:data.entries.filter(entry=>entry?.published!==false)};
    }
  });
})();
