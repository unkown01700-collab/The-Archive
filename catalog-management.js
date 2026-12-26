(()=>{
  'use strict';
  const apiBase='/api/local-catalog-admin';
  const collections=[['gaming','Gaming'],['dlc','Game DLCs'],['anime','Anime'],['anime movies','Anime Movies']];
  const adaptationOptions=['Unfinished Adaptation','Studio Abandoned','Promotional','Complete Adaptation'];
  const knownPersonalFields=new Set([
    'id','category','title','status','progress','progressPercent','queue','rank','watchTimeMinutes','episodesWatched',
    'completionTime','youtubeDetails','edition','legacyEdition','platform','recorded','previouslyPlayed','platinumPlatforms',
    'upcoming','parentGameId','parentAnimeId','relatedMovies','relatedOvas','relatedSpecials','relatedSeries','createdAt','updatedAt',
    'coverImage','homeFeatureImage','releaseDate','releaseNote','notes','mediaType','genres','episodeLengthMinutes','franchiseId',
    'totalEpisodes','adaptationStatuses','ongoingSeries','masterCatalogId','catalogSourceId','artworkSourceModes','source','specialCompletionBadge','maxCompletionTime'
  ]);
  const personalOnlyFields=new Set([
    'status','progress','progressPercent','queue','rank','watchTimeMinutes','episodesWatched','completionTime','youtubeDetails',
    'edition','legacyEdition','platform','recorded','previouslyPlayed','platinumPlatforms','upcoming','createdAt','updatedAt',
    'id','category','coverImage','homeFeatureImage','parentGameId','parentAnimeId','relatedMovies','relatedOvas','relatedSpecials','relatedSeries',
    'masterCatalogId','catalogSourceId','artworkSourceModes','source','specialCompletionBadge','franchiseId'
  ]);
  const relationSpecs={
    parentGame:{label:'Parent Game',collectionId:'gaming',single:true},
    movies:{label:'Related Movies',collectionId:'anime movies',mediaType:'movie'},
    ovas:{label:'Related OVAs',collectionId:'anime movies',mediaType:'ova'},
    specials:{label:'Related Specials',collectionId:'anime movies',mediaType:'special'},
    series:{label:'Related Series',collectionId:'anime'}
  };
  let context={entries:[],categories:[],franchises:[],saveFranchises:null,saveFranchiseAssignments:null},assignState=null,missedState=null,franchiseError='',franchiseSearch='',franchiseFilter='all',catalog=[],revision='',filter='all',visibility='all',search='',orphanOnly=false,missingMaxOnly=false,token='',loading=false,error='',catalogLoadGeneration=0,libraryLoadGeneration=0,dialog=null,editorState=null,libraryAssets=[],libraryCategory='card',librarySearch='',selectedArtworkPath='',artworkActionMenu=null,view='catalog',bulkMessage='',bulkRunning=false,libraryMessage='',libraryBulkRunning=false,uploadDialog=null,uploadDataUrl='',artworkApprovalDialog=null,catalogArtworkHashIndex=null,catalogArtworkUrlHashes=new Map();
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const warning=(field,message)=>({field,message});
  const normalize=value=>String(value??'').normalize('NFKC').toLocaleLowerCase().replace(/\+/g,' + ').replace(/[^\p{L}\p{N}+]+/gu,' ').replace(/\s+/g,' ').trim();
  /* v505: developer-set maximum completion time for Gaming/DLC catalog
     cards; non-developer completion time is capped at this value. */
  const parseMaxCompletion=value=>{const text=String(value??'').replace(/^Completion\s*Time\s*[-:–]\s*/i,'').trim(),pattern=/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)/gi,matches=[...text.matchAll(pattern)];if(!matches.length||text.replace(pattern,'').replace(/[\s,·+.]/g,''))return null;let total=0;const seen=new Set();for(const match of matches){const unit=match[2].toLowerCase(),kind=/^(?:h|hr|hour)/.test(unit)?'h':/^(?:m|min|minute)/.test(unit)?'m':'s';if(seen.has(kind))return null;seen.add(kind);total+=Number(match[1])*(kind==='h'?3600:kind==='m'?60:1)}return Number.isFinite(total)&&total>=0?total:null};
  const canonicalMaxCompletion=value=>{const seconds=parseMaxCompletion(value);if(seconds===null)return'';const total=Math.round(seconds),h=Math.floor(total/3600),m=Math.floor(total%3600/60),sec=total%60;return[h?h+'H':'',m?m+'M':'',sec?sec+'S':''].filter(Boolean).join(' ')||'0H'};
  const getCollectionId=value=>{const normalized=String(value??'').trim().toLowerCase().replace(/\s+/g,' ');if(['games','game','gaming','gaming bookshelf'].includes(normalized))return'gaming';if(normalized.includes('dlc')||normalized.includes('expansion'))return'dlc';if(normalized==='anime'||normalized==='anime library'||normalized==='anime series')return'anime';if(normalized.includes('movie'))return'anime movies';return''};
  const labelFor=id=>collections.find(([key])=>key===id)?.[1]||id;
  /* v561: the developer's given maximum episodes for an anime is the
     totalEpisodes field, or the denominator he wrote in Progress
     (Episode 1/12) / Info. Bulk add carries it to the catalog card so
     normal accounts' progress slider is capped by it. */
  const entryTotalEpisodes=entry=>{
    const direct=Number(entry?.totalEpisodes||entry?.episodeCount);
    if(Number.isSafeInteger(direct)&&direct>0)return direct;
    const progress=String(entry?.progress??''),notes=String(entry?.notes??entry?.info??'');
    const fraction=progress.match(/(?:episodes?\s*)?\d+\s*(?:\/|of)\s*(\d+)\s*(?:episodes?)?/i)
      ||notes.match(/(?:episodes?\s*(?:watched|progress)?|episode\s+progress)\s*[:#-]?\s*\d+\s*(?:\/|of)\s*(\d+)/i)
      ||notes.match(/(?:total\s+episodes?|episode\s+count)\s*[:#-]?\s*(\d+)/i);
    const total=fraction?Number(fraction[1]):null;
    return Number.isSafeInteger(total)&&total>0?total:null;
  };
  /* v564: edition (Anime + Anime Movies) and movie watch time are set
     already by the developer; Bulk add carries them to the catalog card
     as fixedEdition / fixedWatchTimeMinutes so normal accounts get them
     fixed, like maximum episodes. Non-empty only on sync. */
  const entryFixedEdition=(entry,collectionId)=>(collectionId==='anime'||collectionId==='anime movies')?String(entry?.edition||'').trim().slice(0,150):'';
  const entryFixedWatchTime=(entry,collectionId)=>{if(collectionId!=='anime movies')return null;const minutes=Number(entry?.watchTimeMinutes);return Number.isSafeInteger(minutes)&&minutes>0?minutes:null};
  const personalCollectionId=entry=>{const category=context.categories.find(item=>item.id===entry?.category);return getCollectionId(category?.type)||getCollectionId(category?.name)||getCollectionId(category?.id)||getCollectionId(entry?.category)};
  const franchiseNameForEntry=entry=>String((context.franchises||[]).find(fr=>fr.id===entry?.franchiseId)?.name||'').trim().slice(0,100);
  const catalogFranchiseName=record=>String(record?.franchise||record?.franchiseName||'').trim().slice(0,100);
  let enabled=location.protocol==='http:'&&['127.0.0.1','localhost'].includes(location.hostname)&&((location.port||'80')==='4173'||new URLSearchParams(location.search).get('catalogAdminTest')==='1'),desktopDiscovery=null;
  const isEnabled=()=>enabled||window.archiveOnline?.isDeveloper===true;
  window.addEventListener('archive:developer-profile',()=>{if(window.archiveOnline?.isDeveloper===true)window.dispatchEvent(new Event('archive-catalog-management-enabled'))});
  function discoverSharedDesktopAccess(){if(enabled||location.protocol!=='https:')return desktopDiscovery||Promise.resolve();if(desktopDiscovery)return desktopDiscovery;desktopDiscovery=(async()=>{try{const response=await fetch(`${apiBase}/session`,{cache:'no-store',credentials:'same-origin'}),payload=await response.json().catch(()=>({}));if(!response.ok||payload.enabled!==true||!payload.token)return;token=payload.token;enabled=true;window.dispatchEvent(new Event('archive-catalog-management-enabled'))}catch{}})().finally(()=>{desktopDiscovery=null});return desktopDiscovery}
  window.addEventListener('archive:shared-authenticated',discoverSharedDesktopAccess);
  const getSession=async()=>{if(token)return token;const response=await fetch(`${apiBase}/session`,{cache:'no-store',credentials:'same-origin'});const payload=await response.json().catch(()=>({}));if(!response.ok||!payload.token)throw new Error(payload.error||'Local catalog management is unavailable.');token=payload.token;return token};
  async function requestJson(url,options={}){const response=await fetch(url,{cache:'no-store',credentials:'same-origin',...options});const payload=await response.json().catch(()=>({}));if(!response.ok){const failure=new Error(payload.error||'The catalog request could not be completed.');failure.status=response.status;failure.code=payload.code;failure.duplicate=payload.duplicate;throw failure}return payload}

  const onlineCatalog=()=>window.archiveOnline?.enabled?.()===true&&typeof window.archiveOnline.restRequest==='function';
  function rowToRecord(row){
    const data=(row&&typeof row.data==='object'&&row.data)||{};
    const record={...newDraft(),...structuredClone(data)};
    record.catalogId=String(row.id||data.catalogId||'');
    record.collectionId=getCollectionId(row.collection)||getCollectionId(data.collectionId)||'gaming';
    record.title=String(row.title||data.title||'');
    record.franchise=catalogFranchiseName(data);delete record.franchiseName;record.maxCompletionTime=canonicalMaxCompletion(data.maxCompletionTime);
    record.published=row.status!=='unpublished'&&data.published!==false;
    record.artwork={cover:null,homeFeature:null,...(data.artwork||{})};
    if(row.artwork_url)record.artwork.cover=row.artwork_url;
    return record;
  }
  function recordToRow(record){
    const data=structuredClone(record);data.franchise=catalogFranchiseName(record);delete data.franchiseName;
    const cover=String(record.artwork?.cover||'');
    return{id:String(record.catalogId),collection:getCollectionId(record.collectionId)||'gaming',
      title:String(record.title||''),data,
      artwork_url:/^https:\/\//i.test(cover)?cover:null,
      status:record.published===false?'unpublished':'published'};
  }
  // v599 egress fix: one full catalog download per session; repeated
  // opens / bulk checks reuse it. Any catalog write invalidates it, so
  // the next load after a bulk run refetches exactly once.
  let catalogOnlineCache=null,catalogOnlinePromise=null;
  function invalidateCatalogOnlineCache(){catalogOnlineCache=null;catalogOnlinePromise=null}
  window.addEventListener('archive:master-catalog-updated',invalidateCatalogOnlineCache);
  async function loadCatalogOnline(force=false){
    if(!force&&catalogOnlineCache)return structuredClone(catalogOnlineCache);
    if(!force&&catalogOnlinePromise)return structuredClone(await catalogOnlinePromise);
    catalogOnlinePromise=(async()=>{
    const rows=[];const pageSize=1000;
    for(let from=0;;from+=pageSize){
      const page=await window.archiveOnline.restRequest(
        'catalog_entries?select=id,collection,title,data,artwork_url,status&order=title.asc',
        {headers:{Range:`${from}-${from+pageSize-1}`}});
      if(!Array.isArray(page))throw new Error('The online Master Catalog returned an unsupported format.');
      rows.push(...page);
      if(page.length<pageSize)break;
    }
    const records=rows.map(rowToRecord);
    catalogOnlineCache=records;
    return records;
    })().finally(()=>{catalogOnlinePromise=null});
    return structuredClone(await catalogOnlinePromise);
  }
  async function saveCatalogRecordOnline(record){
    // Upload any inline artwork to the shared catalog/ storage folder.
    for(const [slot,suffix] of [['cover','cover'],['homeFeature','home-feature']]){
      const value=String(record.artwork?.[slot]||'');
      if(value.startsWith('data:image/')){
        let hash='';try{hash=await hashDataUrl(value)}catch{}
        const existingUrl=hash&&slot==='cover'?catalogArtworkHashIndex?.get(hash):'';
        if(existingUrl){record.artwork[slot]=existingUrl;continue}
        record.artwork[slot]=await window.archiveOnline.uploadStorageObject(`catalog/${record.catalogId}-${suffix}${hash?'-'+hash.slice(0,16):''}`,value);
        if(hash&&slot==='cover')rememberArtworkHash(hash,record.artwork[slot]);
      }
    }
    await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{
      method:'POST',body:[recordToRow(record)],
      headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
    invalidateCatalogOnlineCache();
  }
  async function loadCatalog(){
    const requestVersion=++catalogLoadGeneration;
    loading=true;error='';renderStatus();
    try{
      if(onlineCatalog()){
        const records=await loadCatalogOnline();
        if(requestVersion!==catalogLoadGeneration)return;
        catalog=records;revision='online';renderCounters();renderList();
      }else{
        const data=await requestJson(apiBase+'/catalog',{headers:{'X-Archive-Catalog-Token':await getSession()}});
        if(requestVersion!==catalogLoadGeneration)return;
        if(data.schemaVersion!==1||!Array.isArray(data.entries))throw new Error('The Master Catalog has an unsupported format.');
        catalog=data.entries;revision=String(data.revision||'');renderCounters();renderList();
      }
    }catch(failure){
      if(requestVersion!==catalogLoadGeneration)return;
      error=failure.message;catalog=[];revision='';renderCounters();renderList();
    }finally{if(requestVersion===catalogLoadGeneration){loading=false;renderStatus()}}
  }
  function assetPreviewUrl(asset){if(asset?.url)return asset.url;if(/^https:\/\//i.test(String(asset?.path||'')))return asset.path;return './catalog/'+String(asset.path||'').split('/').map(encodeURIComponent).join('/')}
  function storagePathFromUrl(url){const match=/\/storage\/v1\/object\/public\/artwork\/(.+)$/.exec(String(url||''));return match?decodeURIComponent(match[1]):''}
  function onlineAssetCategory(name){return /home-feature/i.test(name)?'homeFeature':'card'}
  async function loadLibraryOnline(){
    const [records,objects]=await Promise.all([loadCatalogOnline(),
      window.archiveOnline.listStorageFolder?window.archiveOnline.listStorageFolder('catalog').catch(()=>[]):Promise.resolve([])]);
    catalog=records;
    const byPath=new Map();
    const add=(url,category,use,size)=>{
      if(!/^https:\/\//i.test(String(url||'')))return;
      const existing=byPath.get(url)||{path:url,url,storagePath:storagePathFromUrl(url),categories:[],usedBy:[],active:true,online:true,size:size||0,width:0,height:0};
      if(!existing.categories.includes(category))existing.categories.push(category);
      if(use&&!existing.usedBy.some(item=>item.catalogId===use.catalogId&&item.slot===use.slot))existing.usedBy.push(use);
      if(size)existing.size=size;
      byPath.set(url,existing);
    };
    for(const record of records){
      add(record.artwork?.cover,'card',{title:record.title,catalogId:record.catalogId,slot:'cover'});
      add(record.artwork?.homeFeature,'homeFeature',{title:record.title,catalogId:record.catalogId,slot:'homeFeature'});
    }
    for(const object of objects||[]){
      if(!object?.name||!/\.(?:png|jpe?g|webp)$/i.test(object.name))continue;
      const storagePath='catalog/'+object.name;
      add(window.archiveOnline.publicStorageUrl(storagePath),onlineAssetCategory(object.name),null,Number(object.metadata?.size)||0);
    }
    return [...byPath.values()];
  }
  async function loadLibrary(){
    const requestVersion=++libraryLoadGeneration;
    try{
      if(onlineCatalog()){
        const assets=await loadLibraryOnline();
        if(requestVersion!==libraryLoadGeneration)return;
        libraryAssets=assets;renderLibrary();return;
      }
      const data=await requestJson(apiBase+'/artwork-library?includeArchived=true',{headers:{'X-Archive-Catalog-Token':await getSession()}});
      if(requestVersion!==libraryLoadGeneration)return;
      libraryAssets=Array.isArray(data.assets)?data.assets:[];
      renderLibrary();
    }catch(failure){if(requestVersion!==libraryLoadGeneration)return;throw failure}
  }
  function renderLibraryStatus(){const node=document.querySelector('[data-artwork-library-status]');if(node){node.textContent=libraryMessage;node.hidden=!libraryMessage}}
  function renderLibrary(){
    const root=document.querySelector('[data-artwork-library-list]');
    if(!root)return;
    renderLibraryStatus();
    if(artworkActionMenu)closeArtworkActionMenu();
    const category=libraryCategory,needle=normalize(librarySearch);
    const titleForSort=asset=>{const titles=(asset.usedBy||[]).map(use=>String(use?.title||'').trim()).filter(Boolean).sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base',numeric:true}));return titles[0]||asset.path||''};
    const records=libraryAssets.filter(asset=>asset.categories?.includes(category)&&(!needle||asset.path.toLowerCase().includes(needle)||asset.usedBy?.some(use=>normalize(use.title).includes(needle)))).sort((a,b)=>titleForSort(a).localeCompare(titleForSort(b),undefined,{sensitivity:'base',numeric:true})||a.path.localeCompare(b.path));
    if(selectedArtworkPath&&!records.some(asset=>asset.path===selectedArtworkPath))selectedArtworkPath='';
    root.innerHTML=records.length?records.map(asset=>{
      const archived=asset.active===false,uses=Array.isArray(asset.usedBy)?asset.usedBy:[];
      const titles=[...new Set(uses.map(use=>String(use?.title||'').trim()).filter(Boolean))];
      const title=titles[0]||'',selected=selectedArtworkPath===asset.path;
      const previewClass=category==='homeFeature'?'catalog-artwork-preview catalog-artwork-preview--home-feature':'catalog-artwork-preview';
      const titleMarkup=title?'<span class="catalog-artwork-card-title">'+esc(title)+'</span>':'';
      return '<article class="catalog-artwork-card'+(archived?' is-archived':'')+(selected?' is-selected':'')+'"><button type="button" class="catalog-artwork-card-select" data-artwork-select data-art-path="'+esc(asset.path)+'" aria-label="'+esc(title?'Artwork actions for '+title:'Artwork actions')+'" aria-expanded="'+selected+'"><span class="'+previewClass+'"><img src="'+esc(assetPreviewUrl(asset))+'" alt="" loading="lazy" decoding="async"></span>'+titleMarkup+'</button></article>'
    }).join(''):'<p class="catalog-management-empty">No artwork matches this category and search.</p>';
  }
  function closeArtworkActionMenu(restoreFocus=false){
    const current=artworkActionMenu;
    if(!current)return;
    document.removeEventListener('pointerdown',current.onOutside,true);
    document.removeEventListener('keydown',current.onKeydown,true);
    window.removeEventListener('resize',current.close);
    window.removeEventListener('scroll',current.close,true);
    current.menu.remove();
    if(current.trigger?.isConnected){current.trigger.setAttribute('aria-expanded','false');current.trigger.closest('.catalog-artwork-card')?.classList.remove('is-selected')}
    if(selectedArtworkPath===current.path)selectedArtworkPath='';
    artworkActionMenu=null;
    if(restoreFocus&&current.trigger?.isConnected)current.trigger.focus({preventScroll:true});
  }
  function openArtworkActionMenu(trigger,asset){
    const uses=Array.isArray(asset.usedBy)?asset.usedBy:[],archived=asset.active===false;
    const action=archived?'restore-artwork':'archive-artwork',label=archived?'Restore':'Remove',blocked=!archived&&uses.length>0;
    const title=String(uses[0]?.title||'artwork');
    const menu=document.createElement('div');
    menu.id='artwork-library-action-menu';
    menu.className='add-entry-menu artwork-library-action-menu';
    menu.setAttribute('role','group');
    menu.setAttribute('aria-label','Artwork action');
    const button=document.createElement('button');
    button.type='button';
    button.className='add-entry-menu-option artwork-library-action-option';
    button.textContent=label;
    button.disabled=blocked;
    button.setAttribute('aria-label',blocked?label+' unavailable; assigned to '+uses.length+' Master Catalog entries':label+' '+title);
    if(blocked)button.title='Assigned to '+uses.length+' Master Catalog entries; remove is unavailable while it is in use.';
    menu.append(button);
    document.body.append(menu);
    const place=()=>{
      if(!trigger.isConnected){closeArtworkActionMenu();return}
      const rect=trigger.getBoundingClientRect(),box=menu.getBoundingClientRect(),edge=12,gap=8;
      const left=Math.max(edge,Math.min(rect.left,window.innerWidth-box.width-edge));
      let top=rect.bottom+gap;
      if(top+box.height>window.innerHeight-edge)top=Math.max(edge,rect.top-box.height-gap);
      menu.style.left=left+'px';menu.style.top=top+'px';
    };
    const current={menu,trigger,path:asset.path,onOutside:null,onKeydown:null,close:null};
    current.close=()=>closeArtworkActionMenu();
    current.onOutside=event=>{if(!menu.contains(event.target)&&!trigger.contains(event.target))closeArtworkActionMenu()};
    current.onKeydown=event=>{if(event.key==='Escape'){event.preventDefault();closeArtworkActionMenu(true)}};
    artworkActionMenu=current;
    trigger.setAttribute('aria-expanded','true');
    place();
    document.addEventListener('pointerdown',current.onOutside,true);
    document.addEventListener('keydown',current.onKeydown,true);
    window.addEventListener('resize',current.close);
    window.addEventListener('scroll',current.close,true);
    button.addEventListener('click',async()=>{
      if(button.disabled)return;
      closeArtworkActionMenu();
      await manageArtwork(asset.path,archived?'restore':'archive');
    });
    requestAnimationFrame(()=>button.focus({preventScroll:true}));
  }
  function renderAssetChoiceList(slot,query=''){const container=dialog?.querySelector('[data-art-picker="'+slot+'"]');if(!container)return;const category=slot==='cover'?'card':'homeFeature',needle=normalize(query),records=libraryAssets.filter(asset=>asset.active!==false&&asset.categories?.includes(category)&&(!needle||asset.path.toLowerCase().includes(needle)||asset.usedBy?.some(use=>normalize(use.title).includes(needle))));const list=container.querySelector('[data-art-picker-list]');if(!list)return;list.innerHTML=records.length?records.map(asset=>'<button type="button" class="catalog-management-art-choice'+(editorState.draft.artwork?.[slot]===asset.path?' is-selected':'')+'" data-art-asset-select data-art-slot="'+slot+'" data-art-path="'+esc(asset.path)+'" aria-pressed="'+(editorState.draft.artwork?.[slot]===asset.path?'true':'false')+'"><span><img src="'+esc(assetPreviewUrl(asset))+'" alt="" decoding="async"></span><small>'+asset.width+' × '+asset.height+' · '+Math.ceil(asset.size/1024).toLocaleString()+' KB</small></button>').join(''):'<p class="catalog-management-empty">No shared artwork is available in this category.</p>'}
  async function openAssetChooser(slot){const container=dialog?.querySelector('[data-art-picker="'+slot+'"]');if(!container)return;container.hidden=!container.hidden;if(container.hidden)return;const controls='<div class="catalog-management-art-picker-toolbar"><label class="catalog-management-picker-search">Search shared artwork<input type="search" data-art-picker-search="'+slot+'" placeholder="Search image paths or catalog titles…"></label><button type="button" data-picker-upload="'+slot+'">Choose a new image…</button></div><div class="catalog-management-art-choice-list" data-art-picker-list></div>';container.innerHTML='<p class="catalog-management-status">Loading Artwork Library…</p>';try{if(onlineCatalog()){libraryAssets=await loadLibraryOnline()}else{const data=await requestJson(apiBase+'/artwork-library',{headers:{'X-Archive-Catalog-Token':await getSession()}});libraryAssets=Array.isArray(data.assets)?data.assets:[]}container.innerHTML=controls;renderAssetChoiceList(slot)}catch(error){libraryAssets=[];container.innerHTML=controls+'<p class="catalog-management-status" role="status">'+esc(error.message)+'</p>';const list=container.querySelector('[data-art-picker-list]');if(list)list.innerHTML='<p class="catalog-management-empty">The Artwork Library could not be loaded. You can still choose a new image.</p>'}}
  function onDialogInput(event){
    if(!editorState)return;
    const input=event.target;
    if(input.matches('textarea[name="notes"]'))resizeCatalogInfo(input);
    if(input.matches('[data-art-picker-search]'))renderAssetChoiceList(input.dataset.artPickerSearch,input.value);
    if(input.matches('[data-relation-search]')){
      const key=input.dataset.relationSearch;
      editorState.pendingRelations[key]='';
      renderRelationResults(key);
    }
  }
  function onCatalogCategoryChange(form){const nextCollection=selectedCatalogCollectionId(form),previousCollection=getCollectionId(editorState.draft.collectionId);if(nextCollection&&nextCollection!==previousCollection){const expectedParent=nextCollection==='dlc'?'gaming':nextCollection==='anime movies'?'anime':"";const existingParent=catalog.find(item=>item.catalogId===editorState.draft.parentCatalogId);if(!expectedParent||!existingParent||getCollectionId(existingParent.collectionId)!==expectedParent)editorState.draft.parentCatalogId='';editorState.reviewWarnings=editorState.reviewWarnings.filter(item=>item.field!=='parentCatalogId');editorState.draft.collectionId=nextCollection;const status=form?.querySelector('[data-editor-status]');if(status)status.textContent='';const saveError=form?.querySelector('#entry-save-error');if(saveError){saveError.textContent='';saveError.hidden=true}form?.querySelector('#dlc-parent-game')?.removeAttribute('aria-invalid');form?.querySelector('#anime-movie-parent-anime')?.removeAttribute('aria-invalid')}applyCatalogFieldRules()}
  function onDialogChange(event){
    if(!editorState)return;
    if(event.target.matches('[name="releaseDate"]'))updateCatalogDate(event.target);
    if(event.target.matches('#dlc-parent-game,#anime-movie-parent-anime')){editorState.draft.parentCatalogId=event.target.value||'';editorState.reviewWarnings=editorState.reviewWarnings.filter(item=>item.field!=='parentCatalogId');const status=event.target.form?.querySelector('[data-editor-status]');if(status)status.textContent='';renderCatalogParentWarning(event.target.form)}
    if(event.target.matches('[name="franchiseId"]'))editorState.draft.franchise=String(event.target.value||'').trim().slice(0,100);
    if(event.target.matches('[name="category"]'))onCatalogCategoryChange(event.target.form);else if(event.target.matches('[name="mediaType"]'))applyCatalogFieldRules();
    if(event.target.matches('#cover-file,#home-feature-file')){const slot=event.target.id==='cover-file'?'cover':'homeFeature';editorState.artworkChoiceVersion[slot]++;watchCatalogArtworkFile(slot,event.target)}
  }
  function watchCatalogArtworkFile(slot,input){
    const image=dialog?.querySelector(slot==='cover'?'#cover-preview':'#home-feature-preview');if(!image)return;
    const before=image.getAttribute('src')||'';let finished=false,timer=0;
    const observer=new MutationObserver(()=>{void capture()});
    const capture=async()=>{
      if(finished)return;
      const dataUrl=image.getAttribute('src')||'';
      if(!dataUrl.startsWith('data:image/')||dataUrl===before)return;
      finished=true;observer.disconnect();clearTimeout(timer);
      const field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      const category=slot==='cover'?'card':'homeFeature';let sha256='';
      try{sha256=await hashDataUrl(dataUrl)}catch{}
      if(!editorState||input.form!==dialog?.querySelector('#entry-form'))return;
      const existing=sha256&&libraryAssets.find(asset=>asset.sha256===sha256&&asset.active!==false&&asset.categories?.includes(category));
      editorState.personalArtwork[slot]=existing?null:{dataUrl,sha256,category};
      editorState.draft.artwork={...editorState.draft.artwork,[slot]:existing?.path||null};
      editorState.reviewWarnings=editorState.reviewWarnings.filter(row=>row.field!==field);
      const picker=dialog.querySelector('[data-art-picker="'+slot+'"]');if(picker)picker.hidden=true;
      const clear=dialog.querySelector('[data-picker-clear="'+slot+'"]');if(clear)clear.hidden=false;
      const oldWarning=dialog.querySelector('[data-review-warning="'+field+'"]');if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
      setCatalogArtworkPreview(slot);
    };
    observer.observe(image,{attributes:true,attributeFilter:['src']});
    timer=setTimeout(()=>{capture();observer.disconnect()},15000);
  }
  window.addEventListener('archive:catalog-personal-artwork-selected',event=>{
    const slot=event.detail?.slot,dataUrl=String(event.detail?.dataUrl||'');
    if(!editorState||!dialog?.open||!['cover','homeFeature'].includes(slot)||!dataUrl.startsWith('data:image/'))return;
    const activeState=editorState,form=dialog.querySelector('#entry-form');
    if(form?.dataset.catalogEditor!=='true')return;
    const version=++activeState.artworkChoiceVersion[slot],field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
    activeState.draft.artwork={...activeState.draft.artwork,[slot]:null};
    activeState.personalArtwork[slot]={dataUrl,sha256:'',category:slot==='cover'?'card':'homeFeature'};
    activeState.reviewWarnings=activeState.reviewWarnings.filter(row=>row.field!==field);
    setCatalogArtworkPreview(slot);
    const warningNode=dialog.querySelector('[data-review-warning="'+field+'"]');
    if(warningNode)warningNode.outerHTML=fieldWarningMarkup(field);
    void hashDataUrl(dataUrl).then(sha256=>{
      if(editorState!==activeState||!dialog?.open||version!==activeState.artworkChoiceVersion[slot])return;
      activeState.personalArtwork[slot]={dataUrl,sha256,category:slot==='cover'?'card':'homeFeature'};
    }).catch(()=>{});
  });
  function resetCatalogView(root){
    search='';filter='all';visibility='all';orphanOnly=false;missingMaxOnly=false;
    const searchInput=root.querySelector('[data-catalog-search]');
    const collectionSelect=root.querySelector('[data-catalog-collection]');
    const visibilitySelect=root.querySelector('[data-catalog-visibility]');
    if(searchInput)searchInput.value='';
    if(collectionSelect)collectionSelect.value='all';
    if(visibilitySelect)visibilitySelect.value='all';
    renderList();
  }
  function resetLibraryView(root){
    librarySearch='';libraryCategory='card';selectedArtworkPath='';libraryAssets=[];
    const searchInput=root.querySelector('[data-artwork-library-search]');
    if(searchInput)searchInput.value='';
    root.querySelectorAll('[data-artwork-category]').forEach(button=>{
      const active=button.dataset.artworkCategory==='card';
      button.classList.toggle('is-active',active);button.setAttribute('aria-pressed',String(active));
    });
    renderLibrary();
  }
  function setView(next,forceReset=false,skipLoad=false){
    closeArtworkActionMenu();
    const root=document.querySelector('#catalog-management');if(!root)return;
    const changed=view!==next;view=next;
    root.querySelector('[data-catalog-view-panel="catalog"]').hidden=next!=='catalog';
    root.querySelector('[data-catalog-view-panel="library"]').hidden=next!=='library';root.querySelector('[data-catalog-view-panel="requests"]').hidden=next!=='requests';const franchisePanel=root.querySelector('[data-catalog-view-panel="franchises"]');if(franchisePanel)franchisePanel.hidden=next!=='franchises';
    root.querySelectorAll('[data-catalog-view]').forEach(button=>{
      const active=button.dataset.catalogView===next;
      button.classList.toggle('is-active',active);button.setAttribute('aria-pressed',String(active));
    });
    if(!changed&&!forceReset)return;
    error='';
    if(next==='franchises'){catalogLoadGeneration++;libraryLoadGeneration++;loading=false;error='';renderFranchises();renderStatus();return}if(next==='requests'){catalogLoadGeneration++;libraryLoadGeneration++;loading=false;error='';const host=root.querySelector('[data-user-requests-host]');if(host&&!host.querySelector('#local-user-requests-admin'))host.innerHTML=window.archiveRequestsUi?.adminMarkup?.()||'';window.archiveRequestsUi?.setupAdmin(host?.querySelector('#local-user-requests-admin'));renderStatus();return}if(next==='library'){
      catalogLoadGeneration++;loading=false;resetLibraryView(root);
      if(!skipLoad)loadLibrary().catch(failure=>{
        if(view!=='library')return;
        const list=root.querySelector('[data-artwork-library-list]');
        if(list)list.innerHTML='<p class="catalog-management-empty" role="status">'+esc(failure.message)+'</p>';
      });
    }else{
      libraryLoadGeneration++;resetCatalogView(root);
      if(!skipLoad)void loadCatalog();
    }
    renderStatus();
  }
  function viewNavMarkup(active){return `<nav class="catalog-management-view-nav" aria-label="Developer catalog sections"><button type="button" class="${active==='catalog'?'is-active':''}" data-catalog-view="catalog" aria-pressed="${active==='catalog'?'true':'false'}">Master Catalog</button><button type="button" class="${active==='library'?'is-active':''}" data-catalog-view="library" aria-pressed="${active==='library'?'true':'false'}">Artwork Library</button><button type="button" class="${active==='franchises'?'is-active':''}" data-catalog-view="franchises" aria-pressed="${active==='franchises'?'true':'false'}">Franchises</button><button type="button" class="${active==='requests'?'is-active':''}" data-catalog-view="requests" aria-pressed="${active==='requests'?'true':'false'}"><span class="dev-tab-user-prefix">User </span>Requests</button></nav>`}
  function pageMarkup(){const options=collections.map(([id,label])=>'<option value="'+esc(id)+'">'+esc(label)+'</option>').join('');return `<section class="panel catalog-management" id="catalog-management"><div data-catalog-view-panel="catalog"><header class="catalog-management-heading"><div class="catalog-management-heading-copy"><h2>Master Catalog Management</h2></div><div class="catalog-management-heading-actions">${viewNavMarkup('catalog')}</div></header><p class="catalog-management-status" data-catalog-status role="status" aria-live="polite">Loading catalog…</p><div class="catalog-management-counters" data-catalog-counters aria-label="Master Catalog entry totals"></div><div class="catalog-management-actions"><button type="button" class="primary" data-catalog-action="from-personal">From My Collection</button><button type="button" data-catalog-action="create">Create Entry</button><button type="button" data-catalog-action="bulk-add">Bulk Add</button><button type="button" data-catalog-action="find-duplicates">Find Duplicates</button><button type="button" data-catalog-action="find-orphans" aria-pressed="false">Find Missing</button><button type="button" data-catalog-action="find-missing-max" aria-pressed="false">Missing Max Limit</button></div><div class="catalog-management-toolbar"><label><input type="search" aria-label="Search catalog" data-catalog-search placeholder="Search by title…" autocomplete="off"></label><label><select aria-label="Collection" data-catalog-collection><option value="all">All collections</option>${options}</select></label><label><select aria-label="Publication" data-catalog-visibility><option value="all">All records</option><option value="published">Published</option><option value="unpublished">Unpublished</option></select></label></div><div class="catalog-management-list" data-catalog-list aria-live="polite"></div></div><section data-catalog-view-panel="library" hidden><header class="catalog-management-heading"><div class="catalog-management-heading-copy"><h2>Artwork Library Management</h2></div><div class="catalog-management-heading-actions">${viewNavMarkup('library')}</div></header><div class="catalog-artwork-toolbar"><div class="catalog-artwork-category-row"><div class="catalog-artwork-categories" role="group" aria-label="Artwork category"><button type="button" class="is-active" data-artwork-category="card" aria-pressed="true">Card Artwork · 2:3</button><button type="button" data-artwork-category="homeFeature" aria-pressed="false">Home Feature Artwork · 16:9</button></div><div class="catalog-artwork-upload-actions"><button type="button" class="primary" data-catalog-action="upload-artwork">Upload Artwork</button><button type="button" data-catalog-action="bulk-upload-artwork">Bulk upload entry artwork</button><button type="button" data-catalog-action="dedupe-artwork">Dedupe catalog artwork</button><button type="button" data-catalog-action="find-missing-artwork">Find entries without artwork</button></div></div><label><input type="search" aria-label="Search artwork" data-artwork-library-search placeholder="Search paths or catalog titles…" autocomplete="off"></label></div><p class="catalog-management-status" data-artwork-library-status role="status" aria-live="polite" hidden></p><div class="catalog-artwork-library-list" data-artwork-library-list aria-live="polite"></div></section><section data-catalog-view-panel="franchises" hidden><header class="catalog-management-heading"><div class="catalog-management-heading-copy franchise-heading-copy"><div class="franchise-heading-row"><h2>Franchises</h2><div class="franchise-filter" role="group" aria-label="Filter franchises"><button type="button" class="franchise-missed-toggle" data-missed-action="toggle" aria-pressed="false">Find Missed</button><button type="button" class="is-active" data-franchise-filter="all" aria-pressed="true">All</button><button type="button" data-franchise-filter="unassigned" aria-pressed="false">Unassigned</button></div></div></div><div class="catalog-management-heading-actions">${viewNavMarkup('franchises')}</div></header><p class="catalog-management-status" data-franchise-status role="status" aria-live="polite"></p><div class="franchise-toolbar"><label class="franchise-find"><input type="search" data-franchise-search value="${esc(franchiseSearch)}" placeholder="Find franchise..." autocomplete="off" aria-label="Find franchise"></label><form class="franchise-add-form" data-franchise-add-form><label><input name="franchiseName" maxlength="100" placeholder="New franchise..." autocomplete="off" aria-label="New franchise"></label><button type="submit" class="primary">Add Franchise</button></form></div><div data-missed-host></div><div class="franchise-list" data-franchise-list></div></section><section data-catalog-view-panel="requests" hidden><header class="catalog-management-heading"><div class="catalog-management-heading-copy"></div><div class="catalog-management-heading-actions">${viewNavMarkup('requests')}</div></header><div data-user-requests-host></div></section></section>`}
  function uploadDialogMarkup(){return '<dialog class="catalog-management-dialog catalog-artwork-upload-dialog" id="catalog-artwork-upload-dialog"><form class="catalog-management-editor" data-artwork-upload-form><header><div><h2>Upload Artwork</h2><p>Add a reusable official image. Uploading never changes a catalog entry.</p></div><button type="button" data-upload-close aria-label="Close">×</button></header><div class="catalog-management-form-grid"><label class="catalog-management-field">Artwork category<select name="category" data-upload-category><option value="card">Card Artwork · 2:3</option><option value="homeFeature">Home Feature Artwork · 16:9</option></select></label><label class="catalog-management-field">Choose a PNG, JPEG, or WebP image<input type="file" data-upload-file accept="image/png,image/jpeg,image/webp"></label></div><div class="catalog-artwork-upload-preview"><img data-upload-preview alt="Artwork preview" hidden decoding="async"><span data-upload-placeholder>Choose an image to preview it.</span></div><p class="catalog-management-editor-status" data-upload-status role="status" aria-live="polite"></p><footer><button type="button" data-upload-close>Cancel</button><button type="submit" class="primary" data-upload-submit disabled>Save to Artwork Library</button></footer></form></dialog>'}
  function ensureUploadDialog(){if(uploadDialog?.isConnected)return uploadDialog;if(!document.querySelector('#catalog-artwork-upload-dialog'))document.body.insertAdjacentHTML('beforeend',uploadDialogMarkup());uploadDialog=document.querySelector('#catalog-artwork-upload-dialog');uploadDialog.addEventListener('click',onUploadClick);uploadDialog.addEventListener('change',onUploadChange);uploadDialog.addEventListener('submit',onUploadSubmit);uploadDialog.addEventListener('close',()=>{uploadDataUrl='';uploadDialog?.querySelector('[data-artwork-upload-form]')?.reset();uploadDialog=null});return uploadDialog}
  function openUploadDialog(){ensureUploadDialog().showModal()}
  function onUploadClick(event){if(event.target.closest('[data-upload-close]'))uploadDialog.close()}
  async function onUploadChange(event){const input=event.target;if(!input.matches('[data-upload-file]'))return;const file=input.files?.[0],status=uploadDialog.querySelector('[data-upload-status]'),button=uploadDialog.querySelector('[data-upload-submit]'),preview=uploadDialog.querySelector('[data-upload-preview]'),placeholder=uploadDialog.querySelector('[data-upload-placeholder]');uploadDataUrl='';button.disabled=true;if(!file){preview.hidden=true;placeholder.hidden=false;return}try{if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>8*1024*1024)throw new Error('Choose a PNG, JPEG, or WebP image under 8 MB.');const dataUrl=await fileAsDataURL(file),image=new Image();image.src=dataUrl;await image.decode();if(!image.naturalWidth||!image.naturalHeight)throw new Error('The image dimensions could not be read.');uploadDataUrl=dataUrl;preview.src=dataUrl;preview.hidden=false;placeholder.hidden=true;status.textContent=image.naturalWidth+' × '+image.naturalHeight+' · '+Math.ceil(file.size/1024).toLocaleString()+' KB. Original image bytes will be preserved.';button.disabled=false}catch(error){status.textContent=error.message;preview.hidden=true;placeholder.hidden=false}}
  async function onUploadSubmit(event){event.preventDefault();const form=event.currentTarget,button=form.querySelector('[data-upload-submit]'),status=form.querySelector('[data-upload-status]');if(!uploadDataUrl){status.textContent='Choose and preview an image first.';return}button.disabled=true;status.textContent='Saving reusable library artwork…';try{const category=form.querySelector('[data-upload-category]').value;if(onlineCatalog()){if(window.archiveOnline?.isDeveloper!==true)throw new Error('Uploading artwork needs a developer account.');let digest='';try{digest=(await hashDataUrl(uploadDataUrl)).slice(0,24)}catch{digest=Date.now().toString(36)}await window.archiveOnline.uploadStorageObject(`catalog/library-${category==='homeFeature'?'home-feature':'card'}-${digest}`,uploadDataUrl);libraryMessage='Artwork uploaded to the online library.'}else{await requestJson(apiBase+'/artwork-library',{method:'POST',headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},body:JSON.stringify({action:'upload',category,dataUrl:uploadDataUrl})})}uploadDialog.close();view='library';await loadLibrary()}catch(error){status.textContent=error.message;button.disabled=false}}
  async function manageArtwork(assetPath,action){const asset=libraryAssets.find(item=>item.path===assetPath);if(!asset)return;if(action==='archive'&&asset.usedBy?.length){libraryMessage='This image is still assigned to a Master Catalog entry.';renderLibrary();return}if(action==='archive'&&!window.confirm(onlineCatalog()?'Remove this image from the online library? This deletes the stored file.':'Remove this image from the active library? Its original file will be retained for recovery.'))return;try{if(onlineCatalog()){if(window.archiveOnline?.isDeveloper!==true)throw new Error('Removing artwork needs a developer account.');if(!asset.storagePath)throw new Error('This artwork is linked from outside the catalog storage folder and cannot be removed here.');await window.archiveOnline.deleteStorageObject(asset.storagePath);catalogArtworkHashIndex=null;catalogArtworkUrlHashes=new Map();libraryAssets=libraryAssets.filter(item=>item.path!==assetPath);libraryMessage='Artwork removed from the online library.';renderLibrary();return}const data=await requestJson(apiBase+'/artwork-library',{method:'POST',headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},body:JSON.stringify({action,path:assetPath})});libraryAssets=libraryAssets.map(item=>item.path===assetPath?data.asset:item);renderLibrary()}catch(failure){libraryMessage=failure.message;renderLibrary()}}
  function formatArtworkBytes(bytes){
    const value=Number(bytes)||0;
    if(value>=1024*1024)return (value/(1024*1024)).toFixed(value>=10*1024*1024?0:1)+' MB';
    if(value>=1024)return Math.round(value/1024).toLocaleString()+' KB';
    return value.toLocaleString()+' bytes';
  }
  async function hashArrayBuffer(buffer){
    if(!window.crypto?.subtle)throw new Error('Image identity checking is unavailable in this browser session.');
    const digest=await window.crypto.subtle.digest('SHA-256',buffer);
    return Array.from(new Uint8Array(digest)).map(value=>value.toString(16).padStart(2,'0')).join('');
  }
  async function fetchArtworkHash(url){
    const response=await fetch(url,{credentials:'omit'});
    if(!response.ok)throw new Error('Artwork download failed ('+response.status+').');
    const buffer=await response.arrayBuffer();
    return {hash:await hashArrayBuffer(buffer),size:buffer.byteLength};
  }
  // hash -> canonical cover URL using it (a catalog/ storage URL is
  // preferred over a personal-folder or external link with identical
  // bytes). The index is refreshed on every bulk run: URLs not yet hashed
  // are fetched and added, failed fetches are retried next run, and hashes
  // learned from uploads are kept. It must never go stale within a
  // session -- a stale index is how bulk re-uploaded covers that dedupe
  // had just merged (duplicates kept coming back).
  function isCatalogStorageUrl(url){return /^catalog\//i.test(storagePathFromUrl(url))}
  function rememberArtworkHash(hash,url){
    if(!hash||!/^https:\/\//i.test(String(url||'')))return;
    if(!catalogArtworkHashIndex)catalogArtworkHashIndex=new Map();
    catalogArtworkUrlHashes.set(url,hash);
    const existing=catalogArtworkHashIndex.get(hash);
    if(!existing||(!isCatalogStorageUrl(existing)&&isCatalogStorageUrl(url)))
      catalogArtworkHashIndex.set(hash,url);
  }
  async function buildCatalogArtworkHashIndex(records,onProgress){
    if(!catalogArtworkHashIndex)catalogArtworkHashIndex=new Map();
    const index=catalogArtworkHashIndex;
    const urls=[...new Set((records||[]).map(record=>String(record.artwork?.cover||''))
      .filter(url=>/^https:\/\//i.test(url)))];
    // Canonical upgrade for already-hashed URLs needs no refetch.
    for(const url of urls){const known=catalogArtworkUrlHashes.get(url);if(known)rememberArtworkHash(known,url)}
    const pending=urls.filter(url=>!catalogArtworkUrlHashes.has(url));
    let done=0,failed=0;
    for(let i=0;i<pending.length;i+=4){
      await Promise.all(pending.slice(i,i+4).map(async url=>{
        try{const {hash}=await fetchArtworkHash(url);rememberArtworkHash(hash,url)}
        catch(failure){failed++;console.warn('Existing artwork hash check failed:',url,failure.message)}
        done++;if(onProgress)onProgress(done,pending.length);
      }));
    }
    return {index,failed,cached:pending.length===0};
  }
  // Upload cover jobs ({record,slot,suffix,value} data URLs, or
  // {record,slot,suffix,linkUrl} https links -- personal-folder links
  // included). Every job is hashed and checked against the refreshed
  // catalog index first: identical bytes always reuse the existing
  // catalog URL and are never uploaded again. A link whose bytes are new
  // is uploaded once into catalog/ so later runs reuse that canonical
  // file instead of re-linking each entry's own duplicate copy.
  async function uploadCatalogArtworkJobs(jobs,existingRecords,onProgress){
    let uploaded=0,reused=0,failed=0,linked=0,done=0;
    if(!jobs.length)return {uploaded,reused,failed,linked};
    for(const job of jobs){
      try{job.hash=job.linkUrl?(await fetchArtworkHash(job.linkUrl)).hash:await hashDataUrl(job.value)}
      catch{job.hash=''}
    }
    let index=new Map();
    if(jobs.some(job=>job.hash)){
      const built=await buildCatalogArtworkHashIndex(existingRecords,(checked,total)=>{
        if(onProgress)onProgress('checking existing artwork '+checked+' / '+total);
      });
      index=built.index;
    }
    const groups=new Map();
    jobs.forEach((job,position)=>{
      const key=job.hash||'unhashed-'+position;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(job);
    });
    const groupList=[...groups.values()];
    for(let i=0;i<groupList.length;i+=4){
      await Promise.all(groupList.slice(i,i+4).map(async group=>{
        const first=group[0],existingUrl=first.hash?index.get(first.hash):'';
        if(existingUrl){
          // Identical image already in the catalog: reuse, never upload.
          for(const job of group)job.record.artwork[job.slot]=existingUrl;
          reused+=group.length;
        }else{
          try{
            let dataUrl=first.value||'';
            if(!dataUrl&&first.linkUrl)dataUrl=await fetchCoverAsDataUrl(first.linkUrl);
            if(!dataUrl)throw new Error('No artwork bytes available to upload.');
            const url=await window.archiveOnline.uploadStorageObject('catalog/'+first.record.catalogId+'-'+first.suffix,dataUrl);
            for(const job of group)job.record.artwork[job.slot]=url;
            if(first.hash)rememberArtworkHash(first.hash,url);
            uploaded++;reused+=group.length-1;
          }catch(failure){
            // Bytes could not be fetched/uploaded (e.g. external link
            // blocked by CORS): keep the original link rather than
            // losing the cover. Its hash is remembered so an identical
            // cover reuses this URL instead of uploading a duplicate.
            const fallback=group.find(job=>job.linkUrl);
            if(fallback){
              for(const job of group)job.record.artwork[job.slot]=fallback.linkUrl;
              if(first.hash)rememberArtworkHash(first.hash,fallback.linkUrl);
              linked+=group.length;
            }else{
              failed+=group.length;
              console.warn('Catalog artwork upload failed:',first.record.title,failure.message);
            }
          }
        }
        done+=group.length;
        if(onProgress)onProgress('uploading artwork '+done+' / '+jobs.length);
      }));
    }
    return {uploaded,reused,failed,linked};
  }

  // Personal entries using catalog-default artwork have an empty coverImage:
  // the cover they display comes from the old local catalog
  // (catalog/master-catalog.json -> artwork/<hash> files). Bulk artwork used
  // to skip those entries silently, leaving the online catalog record
  // coverless forever (e.g. Dragon Ball Z: Broly - The Legendary Super
  // Saiyan). Resolve the actual displayed cover instead: personal data URL /
  // https link first (or local-catalog art first for default-mode entries),
  // fetching local artwork files and converting them to data URLs so they
  // can be uploaded to online storage like any other cover.
  async function localCatalogArtworkIndex(){
    const byId=new Map(),byKey=new Map();
    try{
      const source=window.archiveMasterCatalogDataSource;
      if(source&&typeof source.listEntries==='function'){
        const response=await source.listEntries({});
        const rows=Array.isArray(response)?response:Array.isArray(response?.entries)?response.entries:[];
        for(const raw of rows){
          if(!raw||typeof raw!=='object')continue;
          const cover=String(raw.artwork?.cover||raw.coverUrl||raw.artworkUrl||'').trim();
          if(!cover)continue;
          const item={catalogId:String(raw.catalogId||''),title:String(raw.title||''),
            collectionId:getCollectionId(raw.collectionId||raw.collectionKey||raw.collection),cover};
          if(item.catalogId&&!byId.has(item.catalogId))byId.set(item.catalogId,item);
          const key=item.collectionId+'|'+normalize(item.title);
          if(!byKey.has(key))byKey.set(key,[]);
          byKey.get(key).push(item);
        }
      }
    }catch(failure){console.warn('Local catalog artwork lookup failed:',failure.message)}
    return {byId,byKey};
  }
  async function fetchCoverAsDataUrl(url){
    const response=await fetch(url,{credentials:'same-origin'});
    if(!response.ok)throw new Error('Cover download failed ('+response.status+').');
    const blob=await response.blob();
    if(!/^image\/(png|jpeg|webp)$/i.test(blob.type||''))throw new Error('Cover is not a PNG, JPEG, or WebP image.');
    return fileAsDataURL(blob);
  }
  async function resolvePersonalCover(entry,collectionId,localIndex){
    const linkedId=String(entry?.masterCatalogId||entry?.catalogSourceId||'').trim();
    const exactKey=collectionId+'|'+normalize(entry?.title);
    const exactMatches=(localIndex?.byKey.get(exactKey)||[])
      .filter(item=>item.collectionId===collectionId&&normalize(item.title)===normalize(entry?.title));
    const linked=linkedId?localIndex?.byId.get(linkedId):null;
    // Exact match only, never fuzzy: a linked id is trusted only when that
    // local record's normalized title+collection also match this entry
    // (v437 linked One Piece art to Broly through an unchecked match).
    // If several exact-title records carry different covers and the linked
    // id does not pick one of them, the cover is ambiguous: resolve none
    // rather than guess.
    let local=null;
    if(linked&&exactMatches.includes(linked))local=linked;
    else if(exactMatches.length&&new Set(exactMatches.map(item=>item.cover)).size===1)local=exactMatches[0];
    const personal=String(entry?.coverImage||'').trim();
    // Default-mode entries display the local catalog cover; their stored
    // coverImage is stale/not displayed and must never be used as fallback.
    const candidates=entry?.artworkSourceModes?.cover==='default'
      ?[local?.cover]:[personal,local?.cover];
    for(const candidate of candidates){
      const value=String(candidate||'').trim();
      if(!value)continue;
      if(value.startsWith('data:image/'))return {kind:'upload',value};
      if(/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(value)){
        try{return {kind:'upload',value:await fetchCoverAsDataUrl(new URL('./catalog/'+value,document.baseURI).href)}}
        catch(failure){console.warn('Local catalog cover fetch failed:',entry?.title,failure.message);continue}
      }
      if(/^https:\/\//i.test(value)){
        // A same-origin catalog/artwork file is local art, not a stable
        // online link: upload its bytes to storage instead of linking it.
        try{
          const url=new URL(value);
          if(url.origin===location.origin&&url.pathname.includes('/catalog/artwork/'))
            return {kind:'upload',value:await fetchCoverAsDataUrl(url.href)};
        }catch(failure){console.warn('Local catalog cover fetch failed:',entry?.title,failure.message);continue}
        return {kind:'link',value};
      }
      // Any other relative path: try fetching it same-origin.
      try{return {kind:'upload',value:await fetchCoverAsDataUrl(new URL(value,document.baseURI).href)}}
      catch(failure){console.warn('Cover fetch failed:',entry?.title,failure.message)}
    }
    return null;
  }
  async function bulkUploadEntryArtwork(button){
    if(libraryBulkRunning)return;
    if(!onlineCatalog()){libraryMessage='Bulk artwork upload works in online mode: sign in on the online site as developer, then run it there.';renderLibraryStatus();return}
    if(window.archiveOnline?.isDeveloper!==true){libraryMessage='Bulk artwork upload needs a developer account.';renderLibraryStatus();return}
    libraryBulkRunning=true;const originalLabel=button?.textContent;
    if(button){button.disabled=true;button.textContent='Bulk uploading…'}
    try{
      libraryMessage='Bulk artwork: checking catalog entries for missing artwork…';renderLibraryStatus();
      catalog=await loadCatalogOnline();
      const byId=new Map(catalog.map(r=>[String(r.catalogId),r]));
      const byKey=new Map();
      for(const r of catalog){const k=getCollectionId(r.collectionId)+'|'+normalize(r.title);
        if(!byKey.has(k))byKey.set(k,[]);byKey.get(k).push(r)}
      const localIndex=await localCatalogArtworkIndex();
      const jobs=[];let skipped=0,noMatch=0;const noArtTitles=[],queuedRecords=new Set(),repairedTitles=[];
      const touched=new Map();
      for(const entry of Array.isArray(context.entries)?context.entries:[]){
        const collectionId=personalCollectionId(entry),title=String(entry?.title||'').trim();
        if(!collectionId||!title)continue;
        const linkedId=String(entry.masterCatalogId||entry.catalogSourceId||'').trim();
        // Linked id may point at the old local catalog (not online): fall
        // back to normalized title+collection (dash/punctuation variants
        // normalize identically), preferring a coverless record so a
        // duplicate title can never block filling the missing cover.
        const candidates=byKey.get(collectionId+'|'+normalize(title))||[];
        const linkedRecord=linkedId?byId.get(linkedId):null;
        // Exact title+collection only: a linked id pointing at a differently
        // titled record is a wrong link, never a match.
        const record=(linkedRecord&&candidates.includes(linkedRecord)?linkedRecord:null)||
          candidates.find(r=>!/^https:\/\//i.test(String(r.artwork?.cover||'')))||candidates[0];
        if(!record){noMatch++;continue}
        if(queuedRecords.has(record.catalogId))continue;
        // home feature art stays personal/local, never catalog: cover only.
        const currentCover=String(record.artwork?.cover||'').trim();
        let repairing=false;
        if(/^https:\/\//i.test(currentCover)){
          const currentPath=storagePathFromUrl(currentCover);
          // Covers stored under catalog/ were uploaded/deduped for the
          // catalog. Anything else (personal-folder or external link, e.g.
          // the wrong One Piece cover linked to Broly in v437) is suspicious:
          // re-resolve the exact cover and replace it if it differs.
          if(/^catalog\//i.test(currentPath)){skipped++;continue}
          repairing=true;
        }
        const resolved=await resolvePersonalCover(entry,collectionId,localIndex);
        if(!resolved){if(repairing)skipped++;else noArtTitles.push(title);continue}
        if(repairing&&resolved.kind==='link'&&resolved.value===currentCover){skipped++;continue}
        record.artwork={cover:null,homeFeature:null,...(record.artwork||{})};
        queuedRecords.add(record.catalogId);
        // Personal-folder/external links go through the same hash check
        // as uploads: if identical bytes already exist in the catalog
        // (e.g. dedupe repointed this entry to a shared cover), that URL
        // is reused and nothing is re-linked or re-uploaded. Directly
        // linking each entry's own copy is what brought duplicates back
        // after every dedupe.
        if(resolved.kind==='link')jobs.push({record,slot:'cover',suffix:'cover',linkUrl:resolved.value,originalCover:currentCover,repairing,title});
        else jobs.push({record,slot:'cover',suffix:'cover',value:resolved.value,originalCover:currentCover,repairing,title});
      }
      const {uploaded,reused,failed,linked}=await uploadCatalogArtworkJobs(jobs,catalog,message=>{
        libraryMessage='Bulk artwork: '+message+'…';renderLibraryStatus();
        if(button)button.textContent='Bulk uploading…';
      });
      for(const job of jobs){
        const finalCover=String(job.record.artwork[job.slot]||'');
        if(!/^https:\/\//i.test(finalCover))continue;
        if(finalCover===job.originalCover){skipped++;continue}
        if(job.repairing)repairedTitles.push(job.title);
        touched.set(job.record.catalogId,job.record);
      }
      const records=[...touched.values()];
      for(let i=0;i<records.length;i+=100){
        await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{method:'POST',
          body:records.slice(i,i+100).map(recordToRow),headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
      }
      const noArtNote=noArtTitles.length?`, ${noArtTitles.length} matched ${noArtTitles.length===1?'entry':'entries'} had no usable cover (${noArtTitles.slice(0,5).map(t=>'\u201c'+t+'\u201d').join('; ')}${noArtTitles.length>5?'; \u2026':''})`:'';
      const repairedNote=repairedTitles.length?`, ${repairedTitles.length} mismatched cover${repairedTitles.length===1?'':'s'} repaired (${repairedTitles.slice(0,5).map(t=>'\u201c'+t+'\u201d').join('; ')}${repairedTitles.length>5?'; \u2026':''})`:'';
      libraryMessage=`Bulk artwork complete: ${uploaded} uploaded, ${reused} reused identical existing artwork, ${linked} linked, ${records.length} catalog entries updated, ${skipped} already had artwork${repairedNote}${failed?`, ${failed} failed`:''}${noMatch?`, ${noMatch} entries had no catalog match`:''}${noArtNote}.`;
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
      if(typeof toast==='function')toast(libraryMessage);
      await loadLibrary();
    }catch(failure){libraryMessage='Bulk artwork failed: '+failure.message;renderLibraryStatus()}
    finally{libraryBulkRunning=false;if(button){button.disabled=false;button.textContent=originalLabel||'Bulk upload entry artwork'}}
  }
  function hasCoverArtwork(value){
    const text=String(value||'').trim();
    return /^https:\/\//i.test(text)||text.startsWith('data:image/')||/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(text);
  }
  async function findEntriesWithoutArtwork(button){
    if(libraryBulkRunning)return;
    libraryBulkRunning=true;const originalLabel=button?.textContent;
    if(button){button.disabled=true;button.textContent='Checking artwork…'}
    try{
      libraryMessage='Missing artwork check: scanning catalog and personal entries for missing covers…';renderLibraryStatus();
      if(onlineCatalog())catalog=await loadCatalogOnline();
      else if(!catalog.length)await loadCatalog();
      if(error&&!catalog.length)throw new Error(error);
      const byCatalogId=new Map(catalog.map(record=>[String(record.catalogId),record]));
      const byCollectionTitle=(a,b)=>labelFor(a.collectionId).localeCompare(labelFor(b.collectionId))||a.title.localeCompare(b.title,undefined,{sensitivity:'base',numeric:true});
      const catalogMissing=catalog
        .filter(record=>!hasCoverArtwork(record.artwork?.cover))
        .map(record=>({title:String(record.title||'Untitled').trim()||'Untitled',collectionId:getCollectionId(record.collectionId)||'gaming',published:record.published!==false}))
        .sort(byCollectionTitle);
      const personalEntries=Array.isArray(context.entries)?context.entries:[];
      const personalMissing=[];
      for(const entry of personalEntries){
        const collectionId=personalCollectionId(entry),title=String(entry?.title||'').trim();
        if(!collectionId||!title)continue;
        if(entry.artworkSourceModes?.cover!=='default'&&hasCoverArtwork(entry.coverImage))continue;
        let note='';
        if(entry.artworkSourceModes?.cover==='default'){
          const linkedId=String(entry.masterCatalogId||entry.catalogSourceId||'').trim();
          const linked=linkedId?byCatalogId.get(linkedId):null;
          if(linked&&hasCoverArtwork(linked.artwork?.cover))continue; // inherits catalog cover
          note=linked?' (uses catalog default, but the catalog entry has no cover)':' (uses catalog default, but no catalog entry is linked)';
        }
        personalMissing.push({title,collectionId,note});
      }
      personalMissing.sort(byCollectionTitle);
      const catalogLines=catalogMissing.length
        ?catalogMissing.map(item=>`\u2022 ${labelFor(item.collectionId)} \u2014 \u201c${item.title}\u201d${item.published?'':' (Unpublished)'}`)
        :['\u2022 None'];
      const personalLines=personalMissing.length
        ?personalMissing.map(item=>`\u2022 ${labelFor(item.collectionId)} \u2014 \u201c${item.title}\u201d${item.note}`)
        :['\u2022 None'];
      libraryMessage=[
        `Missing cover artwork check: ${catalogMissing.length} catalog entr${catalogMissing.length===1?'y':'ies'} (of ${catalog.length.toLocaleString()} scanned) and ${personalMissing.length} personal entr${personalMissing.length===1?'y':'ies'} (of ${personalEntries.length.toLocaleString()} scanned) have no cover. Home feature artwork is not counted.`,
        'Catalog entries without cover artwork:',
        ...catalogLines,
        'Personal entries without cover artwork:',
        ...personalLines
      ].join('\n');
      renderLibraryStatus();
      if(typeof toast==='function')toast(`Missing cover artwork: ${catalogMissing.length} catalog, ${personalMissing.length} personal \u2014 see the Artwork Library status above.`);
    }catch(failure){libraryMessage='Missing artwork check failed: '+failure.message;renderLibraryStatus()}
    finally{libraryBulkRunning=false;if(button){button.disabled=false;button.textContent=originalLabel||'Find entries without artwork'}}
  }
  async function removeHomeArtworkFromCatalog(button){
    if(libraryBulkRunning)return;
    if(!onlineCatalog()){libraryMessage='Removing home artwork works in online mode: sign in on the online site as developer, then run it there.';renderLibraryStatus();return}
    if(window.archiveOnline?.isDeveloper!==true){libraryMessage='Removing home artwork needs a developer account.';renderLibraryStatus();return}
    if(!window.confirm('Remove ALL home feature artwork from the Master Catalog?\n\nThis deletes catalog/*-home-feature* files from online storage and clears the home artwork link on every catalog entry. Card artwork and your personal home images are not touched.'))return;
    libraryBulkRunning=true;const originalLabel=button?.textContent;
    if(button){button.disabled=true;button.textContent='Removing home artwork…'}
    try{
      libraryMessage='Remove home artwork: checking catalog entries and storage…';renderLibraryStatus();
      const [records,objects]=await Promise.all([loadCatalogOnline(),
        window.archiveOnline.listStorageFolder?window.archiveOnline.listStorageFolder('catalog').catch(()=>[]):Promise.resolve([])]);
      const paths=new Set();
      for(const object of objects||[]){
        if(object?.name&&/-home-feature/i.test(object.name))paths.add('catalog/'+object.name);
      }
      const cleared=[];
      for(const record of records){
        const value=String(record.artwork?.homeFeature||'');
        if(!value)continue;
        const storagePath=storagePathFromUrl(value);
        if(storagePath&&/^catalog\//i.test(storagePath)&&/-home-feature/i.test(storagePath))paths.add(storagePath);
        record.artwork.homeFeature=null;
        cleared.push(record);
      }
      // Clear catalog links first: if a file delete fails, re-running finds the orphan file in storage.
      for(let i=0;i<cleared.length;i+=100){
        await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{method:'POST',
          body:cleared.slice(i,i+100).map(recordToRow),headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
      }
      const list=[...paths];let done=0,deleted=0,failed=0;
      for(let i=0;i<list.length;i+=4){
        await Promise.all(list.slice(i,i+4).map(async path=>{
          try{await window.archiveOnline.deleteStorageObject(path);deleted++}
          catch(failure){failed++;console.warn('Home artwork delete failed:',path,failure.message)}
          done++;libraryMessage=`Remove home artwork: deleting files ${done} / ${list.length}…`;renderLibraryStatus();
          if(button)button.textContent=`Removing… ${done}/${list.length}`;
        }));
      }
      libraryMessage=`Home artwork removed from catalog: ${deleted} storage file${deleted===1?'':'s'} deleted, ${cleared.length} catalog entr${cleared.length===1?'y':'ies'} cleared${failed?`, ${failed} file deletes failed (run again to retry)`:''}.`;
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
      if(typeof toast==='function')toast(libraryMessage);
      await loadLibrary();
    }catch(failure){libraryMessage='Remove home artwork failed: '+failure.message;renderLibraryStatus()}
    finally{libraryBulkRunning=false;if(button){button.disabled=false;button.textContent=originalLabel||'Remove home artwork from catalog'}}
  }
  async function dedupeCatalogArtwork(button){
    if(libraryBulkRunning)return;
    if(!onlineCatalog()){libraryMessage='Deduping catalog artwork works in online mode: sign in on the online site as developer, then run it there.';renderLibraryStatus();return}
    if(window.archiveOnline?.isDeveloper!==true){libraryMessage='Deduping catalog artwork needs a developer account.';renderLibraryStatus();return}
    if(!window.confirm('Dedupe catalog artwork?\n\nEvery catalog cover is downloaded and hashed. Entries whose cover image is byte-identical to an earlier one are repointed to that first file, and the duplicate storage files are deleted. Card artwork only; personal artwork is not touched.'))return;
    libraryBulkRunning=true;const originalLabel=button?.textContent;
    if(button){button.disabled=true;button.textContent='Deduping artwork…'}
    try{
      libraryMessage='Dedupe artwork: loading catalog entries…';renderLibraryStatus();
      const [records,storageObjects]=await Promise.all([loadCatalogOnline(),
        window.archiveOnline.listStorageFolder?window.archiveOnline.listStorageFolder('catalog').catch(()=>[]):Promise.resolve([])]);
      catalog=records;
      const withCover=records.filter(record=>/^https:\/\//i.test(String(record.artwork?.cover||'')));
      const urls=[...new Set(withCover.map(record=>String(record.artwork.cover)))];
      const infoByUrl=new Map();let done=0,hashFailed=0;
      for(let i=0;i<urls.length;i+=4){
        await Promise.all(urls.slice(i,i+4).map(async url=>{
          try{infoByUrl.set(url,await fetchArtworkHash(url))}
          catch(failure){hashFailed++;console.warn('Artwork hash failed:',url,failure.message)}
          done++;libraryMessage='Dedupe artwork: hashing covers '+done+' / '+urls.length+'…';renderLibraryStatus();
          if(button)button.textContent='Deduping… '+done+'/'+urls.length;
        }));
      }
      const urlsByHash=new Map();
      for(const url of urls){
        const info=infoByUrl.get(url);if(!info)continue;
        if(!urlsByHash.has(info.hash))urlsByHash.set(info.hash,[]);
        urlsByHash.get(info.hash).push(url);
      }
      const repoint=new Map(),duplicateFiles=[];let duplicateGroups=0,externalDuplicates=0;
      for(const group of urlsByHash.values()){
        if(group.length<2)continue;
        duplicateGroups++;
        // Keep a catalog/ storage file when one exists, so the shared
        // cover is canonical and bulk repair never re-links duplicates.
        const keptUrl=group.find(url=>isCatalogStorageUrl(url))||group[0];
        for(const duplicateUrl of group.filter(url=>url!==keptUrl)){
          if(duplicateUrl!==keptUrl)repoint.set(duplicateUrl,keptUrl);
          const storagePath=storagePathFromUrl(duplicateUrl);
          if(storagePath&&/^catalog\//i.test(storagePath))
            duplicateFiles.push({path:storagePath,size:infoByUrl.get(duplicateUrl)?.size||0});
          else externalDuplicates++;
        }
      }
      // Orphaned *-cover files (e.g. a delete that failed on an earlier run)
      // whose bytes match a kept cover are duplicates too. Library uploads
      // (library-*) are reusable artwork and are never swept.
      let orphanDuplicates=0;
      const referencedPaths=new Set(records.flatMap(record=>[record.artwork?.cover,record.artwork?.homeFeature])
        .map(value=>storagePathFromUrl(value)).filter(Boolean));
      const orphans=(storageObjects||[]).filter(object=>object?.name&&/-cover\.(?:png|jpe?g|webp)$/i.test(object.name)
        &&!/^library-/i.test(object.name)&&!referencedPaths.has('catalog/'+object.name));
      for(let i=0;i<orphans.length;i+=4){
        await Promise.all(orphans.slice(i,i+4).map(async object=>{
          const path='catalog/'+object.name;
          try{
            const info=await fetchArtworkHash(window.archiveOnline.publicStorageUrl(path));
            if(urlsByHash.has(info.hash)){duplicateFiles.push({path,size:info.size});orphanDuplicates++}
          }catch(failure){console.warn('Orphan artwork hash failed:',path,failure.message)}
        }));
      }
      const updated=[];
      for(const record of withCover){
        const keptUrl=repoint.get(String(record.artwork.cover));
        if(keptUrl){record.artwork.cover=keptUrl;updated.push(record)}
      }
      // Repoint entries first, then delete files: a failed delete leaves an
      // orphan *-cover file that the sweep above catches on the next run.
      for(let i=0;i<updated.length;i+=100){
        libraryMessage='Dedupe artwork: repointing entries '+Math.min(i+100,updated.length)+' / '+updated.length+'…';renderLibraryStatus();
        await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{method:'POST',
          body:updated.slice(i,i+100).map(recordToRow),headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
      }
      let deleted=0,deleteFailed=0,spaceSaved=0,deleteDone=0;
      for(let i=0;i<duplicateFiles.length;i+=4){
        await Promise.all(duplicateFiles.slice(i,i+4).map(async file=>{
          try{await window.archiveOnline.deleteStorageObject(file.path);deleted++;spaceSaved+=file.size}
          catch(failure){deleteFailed++;console.warn('Duplicate artwork delete failed:',file.path,failure.message)}
          deleteDone++;libraryMessage='Dedupe artwork: deleting duplicate files '+deleteDone+' / '+duplicateFiles.length+'…';renderLibraryStatus();
          if(button)button.textContent='Deduping… deleting '+deleteDone+'/'+duplicateFiles.length;
        }));
      }
      catalogArtworkHashIndex=new Map();catalogArtworkUrlHashes=new Map();
      for(const [url,info] of infoByUrl)
        if(!repoint.has(url))rememberArtworkHash(info.hash,url);
      libraryMessage='Dedupe artwork complete: '+duplicateGroups+' duplicate group'+(duplicateGroups===1?'':'s')+', '
        +updated.length+' catalog entr'+(updated.length===1?'y':'ies')+' repointed to a shared cover, '
        +deleted+' duplicate storage file'+(deleted===1?'':'s')+' deleted, about '+formatArtworkBytes(spaceSaved)+' saved'
        +(orphanDuplicates?' (including '+orphanDuplicates+' orphaned duplicate file'+(orphanDuplicates===1?'':'s')+')':'')
        +(externalDuplicates?', '+externalDuplicates+' duplicate link'+(externalDuplicates===1?'':'s')+' pointed outside catalog storage (no file deleted)':'')
        +(hashFailed?', '+hashFailed+' covers could not be downloaded/hashed and were left alone':'')
        +(deleteFailed?', '+deleteFailed+' file deletes failed (remove those files manually in the library)':'')+'.';
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
      if(typeof toast==='function')toast(libraryMessage);
      await loadLibrary();
    }catch(failure){libraryMessage='Dedupe artwork failed: '+failure.message;renderLibraryStatus()}
    finally{libraryBulkRunning=false;if(button){button.disabled=false;button.textContent=originalLabel||'Dedupe catalog artwork'}}
  }
  function countByCollection(){return Object.fromEntries(collections.map(([id])=>{const rows=catalog.filter(item=>getCollectionId(item.collectionId)===id),published=rows.filter(item=>item.published!==false).length;return[id,{total:rows.length,published,unpublished:rows.length-published}]}))}
  function renderCounters(){const root=document.querySelector('[data-catalog-counters]');if(!root)return;const counts=countByCollection(),total=catalog.length,published=catalog.filter(item=>item.published!==false).length,unpublished=total-published;const cards=[['Total catalog entries',total,published,unpublished],...collections.map(([id,label])=>[`${label} entries`,counts[id].total,counts[id].published,counts[id].unpublished])];root.innerHTML=cards.map(([label,value,pub,unpub])=>`<article class="catalog-management-counter"><span>${esc(label)}</span><strong>${value.toLocaleString()}</strong><small>Published ${pub.toLocaleString()} · Unpublished ${unpub.toLocaleString()}</small></article>`).join('')}
  function renderStatus(){const node=document.querySelector('[data-catalog-status]');if(!node)return;const message=error||bulkMessage||(loading?'Loading catalog…':catalog.length?'':'No catalog records are available.');node.textContent=message;node.hidden=!message}
  function artworkPath(record){const value=String(record?.artwork?.cover||'');if(/^https:\/\//i.test(value))return `<img src="${esc(value)}" alt="" loading="lazy" decoding="async">`;return /^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(value)?`<img src="./catalog/${esc(value)}" alt="" loading="lazy" decoding="async">`:'<span class="catalog-management-art-placeholder" aria-hidden="true"></span>'}
  /* v520: orphan finder -- catalog entries with no match in Klaus's
     personal collection (the old short-name records left behind when a
     personal entry was renamed and bulk add created the new title).
     Identity is the same one bulk add uses: collection + normalized
     title ('+' preserved). Matching consumes personal entries
     one-to-one, so an exact duplicate catalog copy also shows as one
     orphan; published records with cover art are matched first, so the
     flagged copy is the unpublished / coverless one. */
  function orphanCatalogIds(){
    const remaining=new Map();
    for(const entry of Array.isArray(context.entries)?context.entries:[]){
      const collectionId=personalCollectionId(entry),normalized=normalize(entry?.title);
      if(!collectionId||!normalized)continue;
      const key=collectionId+'|'+normalized;
      remaining.set(key,(remaining.get(key)||0)+1);
    }
    const orphans=new Set();
    const ordered=[...catalog].sort((a,b)=>
      (a.published===false)-(b.published===false)||
      Boolean(b.artwork?.cover)-Boolean(a.artwork?.cover)||
      String(a.title||'').localeCompare(String(b.title||''),undefined,{sensitivity:'base'})||
      String(a.catalogId).localeCompare(String(b.catalogId)));
    for(const record of ordered){
      const key=getCollectionId(record.collectionId)+'|'+normalize(record.title);
      const left=remaining.get(key)||0;
      if(left>0)remaining.set(key,left-1);else orphans.add(record.catalogId);
    }
    return orphans;
  }
  function toggleOrphanFilter(){
    orphanOnly=!orphanOnly;error='';
    if(orphanOnly){
      const orphans=orphanCatalogIds(),scanned=(Array.isArray(context.entries)?context.entries:[]).length;
      const breakdown=collections.map(([id,label])=>{
        const count=catalog.filter(record=>orphans.has(record.catalogId)&&getCollectionId(record.collectionId)===id).length;
        return count?label+' '+count:'';
      }).filter(Boolean).join(' \u00b7 ');
      bulkMessage=orphans.size
        ?'Not in your collection: '+orphans.size+' catalog entr'+(orphans.size===1?'y':'ies')+(breakdown?' ('+breakdown+')':'')+' with no matching title in your personal collection ('+scanned.toLocaleString()+' scanned). Delete the old renamed ones below; click the button again to show all.'
        :'Not in your collection: none \u2014 every catalog entry matches your personal collection ('+scanned.toLocaleString()+' scanned).';
      if(typeof toast==='function')toast(orphans.size?'Not in your collection: '+orphans.size+' catalog entr'+(orphans.size===1?'y':'ies')+' \u2014 listed below.':'Every catalog entry is in your personal collection.');
    }else bulkMessage='';
    renderList();renderStatus();
  }
  /* v573: missing-max finder -- catalog cards still missing their cap
     (Gaming/DLC maximum completion time, Anime maximum episodes,
     Anime Movies fixed watch time). 0H counts as set (WWE mains).
     PC only (hidden on mobile in gothic.css); the count is the total
     across all four collections, the list still honours the
     collection / publication / search filters. Upcoming and ongoing
     entries ARE listed (v574 exclusion rejected by Klaus): they still
     need a max set, e.g. One Piece capped at its aired episodes, so
     nobody can enter thousands. */
  function recordMissingMax(record){
    const collectionId=getCollectionId(record?.collectionId);
    if(collectionId==='gaming'||collectionId==='dlc')return !canonicalMaxCompletion(record.maxCompletionTime);
    if(collectionId==='anime')return !entryTotalEpisodes(record);
    if(collectionId==='anime movies'){const minutes=Number(record.fixedWatchTimeMinutes);return !(Number.isSafeInteger(minutes)&&minutes>0)}
    return false;
  }
  function missingMaxCount(){return catalog.filter(record=>recordMissingMax(record)).length}
  function toggleMissingMaxFilter(){
    missingMaxOnly=!missingMaxOnly;error='';
    if(missingMaxOnly){
      const missing=catalog.filter(record=>recordMissingMax(record));
      const breakdown=collections.map(([id,label])=>{
        const count=missing.filter(record=>getCollectionId(record.collectionId)===id).length;
        return count?label+' '+count:'';
      }).filter(Boolean).join(' \u00b7 ');
      bulkMessage=missing.length
        ?'Missing Max Limit: '+missing.length+' catalog entr'+(missing.length===1?'y':'ies')+(breakdown?' ('+breakdown+')':'')+' still missing their cap. Set it in Edit (or in your collection, then Bulk Add); click the button again to show all.'
        :'Missing Max Limit: none \u2014 every catalog entry has its max set.';
      if(typeof toast==='function')toast(missing.length?'Missing Max Limit: '+missing.length+' catalog entr'+(missing.length===1?'y':'ies')+' \u2014 listed below.' :'Every catalog entry has its max set.');
    }else bulkMessage='';
    renderList();renderStatus();
  }
  function visibleEntries(orphans){const query=normalize(search),orphanSet=orphanOnly?(orphans||orphanCatalogIds()):null;return catalog.filter(record=>(!orphanSet||orphanSet.has(record.catalogId))&&(!missingMaxOnly||recordMissingMax(record))&&(filter==='all'||getCollectionId(record.collectionId)===filter)&&(visibility==='all'||(visibility==='published'?record.published!==false:record.published===false))&&(!query||normalize(record.title).includes(query)||normalize(catalogFranchiseName(record)).includes(query))).sort((a,b)=>String(a.title||'').localeCompare(String(b.title||''),undefined,{sensitivity:'base'}))}
  function renderList(){const root=document.querySelector('[data-catalog-list]');if(!root)return;const orphans=orphanCatalogIds(),orphanButton=document.querySelector('[data-catalog-action="find-orphans"]');if(orphanButton){orphanButton.classList.toggle('is-active',orphanOnly);orphanButton.setAttribute('aria-pressed',String(orphanOnly));orphanButton.textContent=orphanOnly?'Showing Find Missing ('+orphans.size+') \u2014 show all':'Find Missing'+(catalog.length?' ('+orphans.size+')':'')}const missingButton=document.querySelector('[data-catalog-action="find-missing-max"]'),missingTotal=catalog.length?missingMaxCount():0;if(missingButton){missingButton.classList.toggle('is-active',missingMaxOnly);missingButton.setAttribute('aria-pressed',String(missingMaxOnly));missingButton.textContent=missingMaxOnly?'Showing Missing Max Limit ('+missingTotal+') \u2014 show all':'Missing Max Limit'+(catalog.length?' ('+missingTotal+')':'')}const records=visibleEntries(orphans);root.innerHTML=records.length?records.map(record=>`<article class="catalog-management-row"><span class="catalog-management-row-art">${artworkPath(record)}</span><span class="catalog-management-row-copy"><strong>${esc(record.title)}</strong><small>${esc(labelFor(getCollectionId(record.collectionId)))}${record.releaseYear?` · ${esc(record.releaseYear)}`:''}${catalogFranchiseName(record)?` · ${esc(catalogFranchiseName(record))}`:''} · ${record.published===false?'Unpublished':'Published'}</small></span><span class="catalog-management-row-actions"><button type="button" data-catalog-action="edit" data-catalog-id="${esc(record.catalogId)}">Edit</button><button type="button" data-catalog-action="${record.published===false?'restore':'unpublish'}" data-catalog-id="${esc(record.catalogId)}">${record.published===false?'Publish':'Unpublish'}</button><button type="button" class="danger" data-catalog-action="delete" data-catalog-id="${esc(record.catalogId)}">Delete</button></span></article>`).join(''):'<p class="catalog-management-empty">'+(missingMaxOnly&&!missingTotal?'Every catalog entry has its max set.':orphanOnly?'Every catalog entry is in your personal collection.':'No matching catalog entries.')+'</p>'}
  function statusOptions(current){const set=[...adaptationOptions,...(Array.isArray(current)?current:[])];return [...new Set(set)].map(value=>`<label class="catalog-management-check"><input type="checkbox" name="adaptationStatuses" value="${esc(value)}" ${(editorState.draft.adaptationStatuses||[]).includes(value)?'checked':''}>${esc(value)}</label>`).join('')}
  function selectOptions(rows,value,placeholder){return `<option value="">${esc(placeholder)}</option>${rows.map(row=>`<option value="${esc(row.catalogId)}" ${String(value||'')===String(row.catalogId)?'selected':''}>${esc(row.title)}${row.releaseYear?` (${esc(row.releaseYear)})`:''}</option>`).join('')}`}
  function relationIds(key){
    const d=editorState.draft;
    if(key==='parentGame')return d.parentCatalogId?[d.parentCatalogId]:[];
    return Array.isArray(d.relatedWorks?.[key])?d.relatedWorks[key]:[];
  }
  function relationRows(key){
    const spec=relationSpecs[key];
    if(!spec)return[];
    return catalog.filter(item=>getCollectionId(item.collectionId)===spec.collectionId&&
      (!spec.mediaType||!item.mediaType||normalize(item.mediaType)===spec.mediaType)&&
      (key!=='parentGame'||item.catalogId!==editorState.draft.catalogId));
  }
  function relationName(id){
    const item=catalog.find(row=>row.catalogId===id);
    return item?item.title:'Unresolved catalog link · '+id;
  }
  function relationSelectedMarkup(key){
    return relationIds(key).map(id=>'<span class="catalog-management-relation-chip"><span>'+esc(relationName(id))+'</span><button type="button" data-relation-remove data-relation-key="'+esc(key)+'" data-catalog-id="'+esc(id)+'" aria-label="Remove '+esc(relationName(id))+'">×</button></span>').join('');
  }
  function relationResultsMarkup(key,query){
    const needle=normalize(query),selected=new Set(relationIds(key));
    if(needle.length<2)return'<p class="catalog-management-relation-hint">Type at least two characters to search.</p>';
    const rows=relationRows(key).filter(item=>!selected.has(item.catalogId)&&normalize(item.title).includes(needle))
      .sort((a,b)=>String(a.title).localeCompare(String(b.title),undefined,{sensitivity:'base'})).slice(0,12);
    if(!rows.length)return'<p class="catalog-management-relation-hint">No matching shared works.</p>';
    const pending=editorState.pendingRelations?.[key]||'';
    return rows.map(item=>'<button type="button" role="option" aria-selected="'+(pending===item.catalogId?'true':'false')+'" class="catalog-management-relation-option'+(pending===item.catalogId?' is-selected':'')+'" data-relation-option data-relation-key="'+esc(key)+'" data-catalog-id="'+esc(item.catalogId)+'"><span>'+esc(item.title)+'</span>'+(item.releaseYear?'<small>'+esc(item.releaseYear)+'</small>':'')+'</button>').join('');
  }
  function relationRule(key){return key==='parentGame'?'parentGame':'related-'+key}
  function relationControlMarkup(key){
    const spec=relationSpecs[key],rule=relationRule(key),ids=relationIds(key);
    const hidden=!reviewRuleRelevant(rule,getCollectionId(editorState.draft.collectionId),normalize(editorState.draft.mediaType));
    const searchId='catalog-relation-search-'+key;
    return'<section class="catalog-management-relation-group catalog-management-field catalog-management-wide" data-relation-group="'+esc(key)+'" data-review-rule="'+esc(rule)+'"'+(hidden?' hidden':'')+'>'+
      '<h3>'+esc(spec.label)+'</h3><div class="catalog-management-relation-selected" data-relation-selected>'+relationSelectedMarkup(key)+'</div>'+
      (key==='parentGame'?'<input type="hidden" name="parentCatalogId" value="'+esc(editorState.draft.parentCatalogId||'')+'">':'')+
      '<label for="'+searchId+'">Search '+esc(spec.label.toLowerCase())+'<input id="'+searchId+'" type="search" autocomplete="off" data-relation-search="'+esc(key)+'" placeholder="Search shared entries…"></label>'+
      '<div class="catalog-management-relation-results" data-relation-results="'+esc(key)+'" role="listbox" aria-label="'+esc(spec.label)+' search results" tabindex="0">'+relationResultsMarkup(key,'')+'</div>'+
      '<button type="button" data-relation-add="'+esc(key)+'" '+(!editorState.pendingRelations?.[key]?'disabled':'')+'>'+(key==='parentGame'?'Set Parent Game':'Add Related Work')+'</button>'+
      fieldWarningMarkup(key==='parentGame'?'parentCatalogId':'relation:'+key)+'</section>';
  }
  function renderRelationResults(key){
    const group=dialog?.querySelector('[data-relation-group="'+key+'"]');
    if(!group)return;
    const input=group.querySelector('[data-relation-search="'+key+'"]');
    const results=group.querySelector('[data-relation-results="'+key+'"]');
    const add=group.querySelector('[data-relation-add="'+key+'"]');
    if(results)results.innerHTML=relationResultsMarkup(key,input?.value||'');
    if(add){
      const pending=editorState.pendingRelations?.[key]||'';
      add.disabled=!pending||!relationRows(key).some(item=>item.catalogId===pending)||relationIds(key).includes(pending);
    }
  }
  function refreshRelationControl(key){
    const group=dialog?.querySelector('[data-relation-group="'+key+'"]');
    if(!group)return;
    const selected=group.querySelector('[data-relation-selected]');
    if(selected)selected.innerHTML=relationSelectedMarkup(key);
    if(key==='parentGame'){
      const hidden=group.querySelector('[name="parentCatalogId"]');
      if(hidden)hidden.value=editorState.draft.parentCatalogId||'';
    }
    renderRelationResults(key);
    applyCatalogFieldRules();
  }
  function fieldWarningMarkup(field){
    const rows=(editorState.reviewWarnings||[]).filter(item=>item.field===field);
    return rows.map(item=>'<small class="catalog-management-review-warning" data-review-warning="'+esc(field)+'" role="status">'+esc(item.message)+'</small>').join('');
  }
  function hasFieldValue(value){
    if(Array.isArray(value))return value.length>0;
    if(typeof value==='boolean')return value;
    return value!==null&&value!==undefined&&String(value)!=='';
  }
  function reviewRuleRelevant(rule,collectionId,mediaType){
    if(rule==='mediaType')return collectionId==='anime movies';
    if(rule==='genres')return collectionId==='gaming'||collectionId==='anime';
    if(rule==='totalEpisodes'||rule==='episodeLengthMinutes')
      return collectionId==='anime'||collectionId==='anime movies'&&['ova','tv series','series'].includes(mediaType);
    if(rule==='adaptationStatuses'||rule==='ongoingSeries')return collectionId==='anime';
    if(rule==='maxCompletionTime')return collectionId==='gaming'||collectionId==='dlc';
    if(rule==='parentGame')return collectionId==='dlc';
    if(rule==='parentAnime')return collectionId==='anime movies';
    if(rule.startsWith('related-')){
      const key=rule.slice('related-'.length);
      return key==='series'?collectionId==='anime movies':collectionId==='anime';
    }
    return true;
  }
  function ruleHasValue(rule,form){
    const d=editorState.draft;
    if(rule==='genres')return hasFieldValue(d.genres);
    if(rule==='totalEpisodes')return hasFieldValue(d.totalEpisodes);
    if(rule==='episodeLengthMinutes')return hasFieldValue(d.episodeLengthMinutes);
    if(rule==='adaptationStatuses')return hasFieldValue(d.adaptationStatuses)||Boolean(d.ongoingSeries);
    if(rule==='ongoingSeries')return Boolean(d.ongoingSeries);
    if(rule==='parentGame'||rule==='parentAnime')return Boolean(d.parentCatalogId);
    if(rule.startsWith('related-'))return relationIds(rule.slice('related-'.length)).length>0;
    const node=form?.querySelector('[data-review-rule="'+rule+'"]');
    return node?[...node.querySelectorAll('input:not([type="hidden"]),select,textarea')].some(input=>input.type==='checkbox'?input.checked:hasFieldValue(input.value)):false;
  }
  function ruleHidden(rule,collectionId,mediaType){
    return !reviewRuleRelevant(rule,collectionId,mediaType)?' hidden':'';
  }
  function setCatalogParentGameOptions(form,collectionId){
    if(!editorState||collectionId!=='dlc')return;
    const select=form?.querySelector('#dlc-parent-game');if(!select)return;
    const selected=String(editorState.draft.parentCatalogId||'');
    const games=catalog.filter(item=>getCollectionId(item.collectionId)==='gaming').sort((a,b)=>String(a.title||'').localeCompare(String(b.title||'')));
    select.innerHTML='<option value="">No parent game</option>'+games.map(item=>'<option value="'+esc(item.catalogId)+'">'+esc(item.title)+'</option>').join('');
    if(selected&&!games.some(item=>item.catalogId===selected))select.insertAdjacentHTML('beforeend','<option value="'+esc(selected)+'">Unavailable parent game</option>');
    select.value=selected;
  }
  function setCatalogParentAnimeOptions(form,collectionId){
    if(!editorState||collectionId!=='anime movies')return;
    const select=form?.querySelector('#anime-movie-parent-anime');if(!select)return;
    const selected=String(editorState.draft.parentCatalogId||'');
    const anime=catalog.filter(item=>getCollectionId(item.collectionId)==='anime').sort((a,b)=>String(a.title||'').localeCompare(String(b.title||'')));
    select.innerHTML='<option value="">No parent anime</option>'+anime.map(item=>'<option value="'+esc(item.catalogId)+'">'+esc(item.title)+'</option>').join('');
    if(selected&&!anime.some(item=>item.catalogId===selected))select.insertAdjacentHTML('beforeend','<option value="'+esc(selected)+'">Unavailable parent anime</option>');
    select.value=selected;
  }
  function renderCatalogParentWarning(form){
    const collectionId=selectedCatalogCollectionId(form);
    const selector=collectionId==='anime movies'?'#anime-movie-parent-anime':collectionId==='dlc'?"#dlc-parent-game":"";
    const select=selector?form?.querySelector(selector):null;if(!select){for(const node of form?.querySelectorAll('[data-review-warning="parentCatalogId"]')||[])node.remove();return}
    for(const node of form.querySelectorAll('[data-review-warning="parentCatalogId"]'))node.remove();
    const warning=fieldWarningMarkup('parentCatalogId');if(warning)select.closest('label')?.insertAdjacentHTML('afterend',warning);
  }
  function populateCatalogFranchiseOptions(form){
    const field=form?.querySelector('#franchise-field'),select=form?.elements.namedItem('franchiseId');
    if(!field||!select)return;
    const current=catalogFranchiseName(editorState?.draft);
    const names=[...new Set((context.franchises||[]).map(fr=>String(fr.name||'').trim()).filter(Boolean))]
      .sort((a,b)=>a.localeCompare(b,undefined,{sensitivity:'base'}));
    if(current&&!names.some(name=>name.toLocaleLowerCase()===current.toLocaleLowerCase()))names.push(current);
    select.replaceChildren(new Option('No franchise',''),...names.map(name=>new Option(name,name)));
    select.value=names.find(name=>name.toLocaleLowerCase()===current.toLocaleLowerCase())||'';
    field.hidden=false;
  }
  function applyCatalogFieldRules(){
    if(!editorState||!dialog)return;
    const form=dialog.querySelector('#entry-form');
    if(typeof window.archiveApplyPersonalEntryFieldRules==='function')window.archiveApplyPersonalEntryFieldRules();
    const collectionId=selectedCatalogCollectionId(form);if(collectionId)editorState.draft.collectionId=collectionId;
    const mediaType=normalize(form?.elements.namedItem('mediaType')?.value||editorState.draft.mediaType);
    for(const node of dialog.querySelectorAll('[data-review-rule]'))node.hidden=!reviewRuleRelevant(node.dataset.reviewRule,collectionId,mediaType);
    ensureCatalogTotalEpisodesField(form).hidden=!reviewRuleRelevant('totalEpisodes',collectionId,mediaType);
    ensureCatalogMaxCompletionField(form).hidden=!reviewRuleRelevant('maxCompletionTime',collectionId,mediaType);
    setCatalogParentGameOptions(form,collectionId);
    setCatalogParentAnimeOptions(form,collectionId);
    populateCatalogFranchiseOptions(form);const related=form.querySelector('#related-works-editor');
    const intro=form.querySelector('#related-works-editor > .subtle');if(intro)intro.textContent='Link related entries from the Master Catalog. Links never create or delete entries.';
    renderCatalogRelations();if(related)related.hidden=true;
    renderCatalogParentWarning(form);
  }
  function ensureCatalogMaxCompletionField(form){let label=form.querySelector('.master-catalog-max-completion-field');if(!label){label=document.createElement('label');label.className='master-catalog-max-completion-field';label.dataset.catalogGenerated='true';label.hidden=true;label.innerHTML='Maximum Completion Time<input name="catalogMaxCompletionTime" type="text" maxlength="40" placeholder="e.g. 25H or 25H 30M" autocomplete="off">';const anchor=form.querySelector('#release-progress-fields');if(anchor)anchor.append(label);else form.append(label)}return label}
  function ensureCatalogTotalEpisodesField(form){let label=form.querySelector('.master-catalog-total-episodes-field');if(!label){label=document.createElement('label');label.className='master-catalog-total-episodes-field';label.dataset.catalogGenerated='true';label.hidden=true;label.innerHTML='Total Episodes<input name="catalogTotalEpisodes" type="number" min="1" max="100000" step="1" inputmode="numeric" autocomplete="off">';const anchor=form.querySelector('#anime-episode-media-fields');if(anchor)anchor.after(label);else{const media=form.querySelector('#media-type-field');if(media)media.before(label);else form.append(label)}}return label}function catalogCategoryValue(collectionId){const match=context.categories.find(item=>personalCollectionId({category:item.id})===collectionId);return String(match?.id||collectionId)}
  function setCatalogCategoryOptions(form){const select=form.elements.namedItem('category');if(select)select.replaceChildren(...collections.map(([id,label])=>{const option=new Option(label,catalogCategoryValue(id));option.dataset.catalogCollectionId=id;return option}))}function selectedCatalogCollectionId(form){const select=form?.elements.namedItem('category'),option=select?.selectedOptions?.[0];return getCollectionId(option?.dataset?.catalogCollectionId)||personalCollectionId({category:select?.value})||getCollectionId(select?.value)||getCollectionId(editorState?.draft.collectionId)}
  function generatedNode(tag,attributes={},text=''){const node=document.createElement(tag);for(const[key,value]of Object.entries(attributes)){if(key==='class')node.className=value;else if(key==='dataset')Object.assign(node.dataset,value);else node.setAttribute(key,value)}if(text)node.textContent=text;node.dataset.catalogGenerated='true';return node}
  function addCatalogStatusAndDuplicateNodes(form){
    let status=form.querySelector('[data-editor-status]');if(!status){status=generatedNode('p',{class:'catalog-management-editor-status',role:'status','aria-live':'polite'});status.dataset.editorStatus='';const errorNode=form.querySelector('#entry-save-error');if(errorNode)errorNode.before(status);else form.append(status)}
    let panel=form.querySelector('[data-duplicate-panel]');if(!panel){panel=generatedNode('div',{class:'catalog-management-duplicate-panel'});panel.dataset.duplicatePanel='';panel.hidden=true;status.before(panel)}
    let title=form.querySelector('[data-catalog-entry-title]');if(!title){title=generatedNode('p',{class:'catalog-management-review-entry-title'});title.dataset.catalogEntryTitle='';title.hidden=true;form.querySelector('#editor-title')?.after(title)}
    let year=form.elements.namedItem('releaseYear');if(!year){year=generatedNode('input',{type:'hidden',name:'releaseYear'});form.querySelector('.dialog-heading')?.after(year)}
    const submit=form.querySelector('button[type="submit"]');if(submit)submit.dataset.editorSubmit='';
  }
  function captureSharedForm(form){
    const relationHost=form.querySelector('#related-work-fields'),relationNodes=document.createDocumentFragment();
    while(relationHost?.firstChild)relationNodes.append(relationHost.firstChild);
    const nodes=[form,...form.querySelectorAll('*')],attributes=nodes.map(node=>[node,[...node.attributes].map(attribute=>[attribute.name,attribute.value])]);
    const values=[...form.querySelectorAll('input,select,textarea')].map(node=>[node,node.value,node.checked]);
    const selectMarkup=['#entry-category','#entry-status','#entry-rank','#dlc-parent-game','#anime-movie-parent-anime','#entry-franchise'].map(selector=>{const node=form.querySelector(selector);return[node,node?.innerHTML]});
    return{form,dialogAttributes:[...dialog.attributes].map(attribute=>[attribute.name,attribute.value]),attributes,values,selectMarkup,relationHost,relationNodes,
      editorTitle:form.querySelector('#editor-title')?.textContent||'',actions:['#delete-entry','#add-cover-artwork','#add-home-feature-artwork','#remove-cover','#remove-home-feature'].map(selector=>{const node=form.querySelector(selector);return[node,node?.onclick]}),
      actionText:['#delete-entry','#add-cover-artwork','#add-home-feature-artwork','#remove-cover','#remove-home-feature','button[type="submit"]'].map(selector=>{const node=form.querySelector(selector);return[node,node?.textContent]}),
      labels:['#edition-label','#release-detail-label','#progress-label'].map(selector=>{const node=form.querySelector(selector);return[node,node?.textContent]}),artLegend:form.querySelector('.art-fields legend')?.textContent||''};
  }
  function restoreAttributes(node,attributes){if(!node)return;for(const attribute of [...node.attributes])node.removeAttribute(attribute.name);for(const[name,value]of attributes)node.setAttribute(name,value)}
  function restoreSharedForm(){
    if(dialog?.open)return;
    const snapshot=editorState?.formSnapshot;if(!snapshot)return;const form=snapshot.form;
    form.querySelectorAll('[data-catalog-generated]').forEach(node=>node.remove());
    if(snapshot.relationHost){snapshot.relationHost.replaceChildren();snapshot.relationHost.append(snapshot.relationNodes)}
    for(const[node,markup]of snapshot.selectMarkup)if(node&&markup!==undefined)node.innerHTML=markup;
    for(const[node,attributes]of snapshot.attributes)if(node.isConnected)restoreAttributes(node,attributes);
    for(const[node,value,checked]of snapshot.values){if(!node.isConnected)continue;if(node.type==='checkbox'||node.type==='radio')node.checked=checked;else if(node.type!=='file')node.value=value}
    for(const[node,handler]of snapshot.actions)if(node)node.onclick=handler;
    for(const[node,value]of snapshot.actionText)if(node&&value!==null)node.textContent=value;
    for(const[node,value]of snapshot.labels)if(node)node.textContent=value;
    const legend=form.querySelector('.art-fields legend');if(legend)legend.textContent=snapshot.artLegend;
    const title=form.querySelector('#editor-title');if(title)title.textContent=snapshot.editorTitle;
    for(const[name,value]of snapshot.dialogAttributes)if(!dialog.hasAttribute(name))dialog.setAttribute(name,value);
    for(const attribute of [...dialog.attributes])if(!snapshot.dialogAttributes.some(([name])=>name===attribute.name))dialog.removeAttribute(attribute.name);
    dialog=null;editorState=null;
  }
  function renderCatalogRelations(){const host=dialog?.querySelector('#related-work-fields');if(host)host.replaceChildren();const section=dialog?.querySelector('#related-works-editor');if(section)section.hidden=true}
  function setCatalogArtworkPreview(slot){
    const form=dialog?.querySelector('#entry-form'),img=form?.querySelector(slot==='cover'?'#cover-preview':'#home-feature-preview'),personal=editorState?.personalArtwork?.[slot],value=personal?.dataUrl||editorState?.draft.artwork?.[slot]||'';if(!img)return;
    const src=String(value).startsWith('data:')?value:/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(String(value))?'./catalog/'+value:'';img.hidden=!src;if(src)img.src=src;else img.removeAttribute('src');
    const remove=form.querySelector(slot==='cover'?'#remove-cover':'#remove-home-feature');if(remove){remove.disabled=!Boolean(src);remove.hidden=!Boolean(src)}
  }
  function populateCatalogEditor(current){
    const form=current?.querySelector('#entry-form');if(!form)return false;
    editorState.formSnapshot=captureSharedForm(form);current.classList.add('catalog-shared-mode');current.dataset.catalogMode=editorState.mode;form.classList.add('catalog-shared-mode');form.dataset.catalogEditor='true';form.reset();
    addCatalogStatusAndDuplicateNodes(form);setCatalogCategoryOptions(form);
    const d=editorState.draft,collectionId=getCollectionId(d.collectionId)||'gaming';
    form.elements.namedItem('id').value='';form.elements.namedItem('title').value=String(d.title||'');form.elements.namedItem('category').value=catalogCategoryValue(collectionId);
    form.elements.namedItem('releaseDate').value=typeof window.formatReleaseDate==='function'?window.formatReleaseDate(d.releaseDate):String(d.releaseDate||'');
    form.elements.namedItem('releaseNote').value=String(d.releaseNote||'');form.elements.namedItem('mediaType').value=String(d.mediaType||'');form.elements.namedItem('notes').value=String(d.notes||'');
    const year=form.elements.namedItem('releaseYear');if(year)year.value=d.releaseYear??'';
    const total=ensureCatalogTotalEpisodesField(form).querySelector('[name="catalogTotalEpisodes"]');if(total)total.value=d.totalEpisodes??'';
    const maxCompletion=ensureCatalogMaxCompletionField(form).querySelector('[name="catalogMaxCompletionTime"]');if(maxCompletion)maxCompletion.value=canonicalMaxCompletion(d.maxCompletionTime);
    const length=form.elements.namedItem('episodeLengthMinutes');if(length)length.value=d.episodeLengthMinutes??'';
    for(const input of form.querySelectorAll('[name="genres"]'))input.checked=collectionId==='gaming'&&(d.genres||[]).includes(input.value);for(const input of form.querySelectorAll('[name="animeGenres"]'))input.checked=collectionId==='anime'&&(d.genres||[]).includes(input.value);
    for(const input of form.querySelectorAll('[name="adaptationStatuses"]'))input.checked=collectionId==='anime'&&(d.adaptationStatuses||[]).includes(input.value);
    const ongoing=form.elements.namedItem('ongoingSeries');if(ongoing)ongoing.checked=collectionId==='anime'&&Boolean(d.ongoingSeries);
    const title=form.querySelector('#editor-title'),entryTitle=form.querySelector('[data-catalog-entry-title]'),review=editorState.mode==='catalog-review';
    title.textContent=review?'Review':editorState.title;entryTitle.textContent=String(d.title||'');entryTitle.hidden=!review;form.querySelector('.dialog-heading .eyebrow').hidden=true;
    const submit=form.querySelector('[data-editor-submit]');if(submit){submit.textContent=editorState.mode==='catalog-edit'?'Save Changes':'Publish';submit.disabled=Boolean(editorState.artworkLookupPending)}
    const cancel=form.querySelector('#delete-entry');if(cancel){cancel.hidden=false;cancel.textContent='Cancel';cancel.classList.remove('danger');cancel.onclick=()=>current.close()}
    const duplicate=form.querySelector('[data-duplicate-panel]');if(duplicate)duplicate.hidden=true;
    applyCatalogFieldRules();renderCatalogRelations();
    setCatalogArtworkPreview('cover');setCatalogArtworkPreview('homeFeature');
    const notes=form.elements.namedItem('notes');if(notes){notes.maxLength=100000;resizeCatalogInfo(notes)}
    const warnings=editorState.reviewWarnings||[];if(warnings.length){const node=generatedNode('div',{class:'catalog-management-review-source-warning',role:'status'});for(const row of warnings){const p=document.createElement('p');p.textContent=row.message;node.append(p)}form.querySelector('.dialog-heading')?.after(node)}
    form.dataset.masterCatalogId=editorState.draft.catalogId||'';form.dataset.duplicateAcknowledged='';return true;
  }
  function resizeCatalogInfo(info){if(!info)return;info.style.height='auto';info.style.height=info.scrollHeight+'px'}
  function updateCatalogDate(input){const form=input?.form,year=form?.elements.namedItem('releaseYear'),value=String(input?.value??'').trim();if(!year)return;const normalized=typeof window.normalizeReleaseDate==='function'?window.normalizeReleaseDate(value):null;if(normalized){year.value=normalized.slice(0,4);if(typeof window.formatReleaseDate==='function')input.value=window.formatReleaseDate(normalized)}else year.value=/^\d{4}$/.test(value)?value:''}
  let sharedEditorBound=false;
  function ensureDialog(){
    if(!editorState)return null;dialog=document.querySelector('#editor');if(!dialog||!populateCatalogEditor(dialog)){dialog=null;editorState=null;return null}
    if(!sharedEditorBound){const current=dialog,form=current.querySelector('#entry-form');current.addEventListener('click',onDialogClick,true);current.addEventListener('input',onDialogInput);current.addEventListener('change',onDialogChange);current.addEventListener('close',()=>{if(current.open)return;if(activeCatalogInspector?.open)activeCatalogInspector.close();restoreSharedForm()});form.addEventListener('submit',event=>{if(!editorState)return;event.preventDefault();event.stopImmediatePropagation();void onEditorSubmit(event)},true);sharedEditorBound=true}
    dialog.showModal();const form=dialog.querySelector('#entry-form');requestAnimationFrame(()=>resizeCatalogInfo(form.querySelector('[name="notes"]')));return dialog;
  }
  function showEditor(draft,title,warnings=[],options={}){
    editorState={draft:structuredClone(draft),title,reviewWarnings:Array.isArray(warnings)?warnings:[],mode:options.mode||(options.isPersonalReview?'catalog-review':draft.catalogId?'catalog-edit':'catalog-create'),isPersonalReview:options.mode==='catalog-review'||options.isPersonalReview===true,personalArtwork:structuredClone(options.personalArtwork||{cover:null,homeFeature:null}),pendingRelations:{},artworkChoiceVersion:{cover:0,homeFeature:0},artworkLookupPending:Boolean(options.artworkLookupPending),artworkOmitted:false,artworkApproval:null,allowPossibleDuplicate:false};
    ensureDialog();
  }  function newDraft(){
    return{catalogId:'',title:'',collectionId:'gaming',releaseDate:'',releaseYear:'',releaseNote:'',mediaType:'',genres:[],
      totalEpisodes:'',episodeLengthMinutes:'',maxCompletionTime:'',fixedEdition:'',fixedWatchTimeMinutes:null,adaptationStatuses:[],ongoingSeries:false,parentCatalogId:'',
      relatedWorks:{movies:[],ovas:[],specials:[],series:[]},franchise:'',notes:'',artwork:{cover:null,homeFeature:null}};
  }
  function getEntryTitleMap(){return new Map(catalog.map(item=>[item.catalogId,item]))}
  function bestCatalogMatch(entry,collectionId){
    const target=getCollectionId(collectionId),explicitId=String(entry?.masterCatalogId||entry?.catalogSourceId||entry?.catalogId||'').trim();
    if(explicitId){
      const explicit=catalog.find(item=>item.catalogId===explicitId&&getCollectionId(item.collectionId)===target);
      if(explicit)return explicit;
    }
    const title=normalize(entry?.title);
    if(!title)return null;
    const sourceYear=Number(entry.releaseYear)||Number(String(entry.releaseDate||'').slice(0,4))||null;
    const sourceType=normalize(entry.mediaType);
    const hits=catalog.filter(item=>{
      if(getCollectionId(item.collectionId)!==target||normalize(item.title)!==title)return false;
      const targetYear=Number(item.releaseYear)||Number(String(item.releaseDate||'').slice(0,4))||null;
      const targetType=normalize(item.mediaType);
      if(sourceYear&&targetYear&&sourceYear!==targetYear)return false;
      if(sourceType&&targetType&&sourceType!==targetType)return false;
      return true;
    });
    return hits.length===1?hits[0]:null;
  }
  function safeReleaseNote(entry,collectionId,warnings){
    const detail=String(entry.releaseNote??''),platform=String(entry.platform??'').trim();
    const platformOnly=/^(?:(?:pc|windows|mac(?:os)?|linux|ps[345]|playstation(?:\s*[345])?|xbox(?:\s+(?:one|series(?:\s+[xs])?))?|switch|nintendo switch|steam|epic games store)(?:\s*(?:\/|,|&|\+)\s*|$))+$/i;
    const duplicatesPlatform=platform&&normalize(platform)===normalize(detail);
    if(collectionId==='gaming'&&(duplicatesPlatform||platformOnly.test(detail))){
      warnings.push(warning('releaseNote','This value is the archive’s personal platform selection, so it was not copied as shared release information.'));
      return'';
    }
    return detail;
  }
  function catalogLinkForPersonal(id,targetCollection){
    const key=String(id||'');
    if(!key)return null;
    const direct=catalog.find(item=>item.catalogId===key&&getCollectionId(item.collectionId)===targetCollection);
    if(direct)return direct;
    const linked=context.entries.find(item=>String(item.id)===key);
    return linked?bestCatalogMatch(linked,targetCollection):null;
  }
  function sourceRelationships(entry,collectionId,d,warnings){
    const mappings=[];
    if(collectionId==='anime'){
      for(const [sourceKey,targetKey,label] of [
        ['relatedMovies','movies','Movie'],['relatedOvas','ovas','OVA'],['relatedSpecials','specials','Special']
      ]){
        const ids=Array.isArray(entry[sourceKey])?entry[sourceKey]:[];
        for(const id of ids)mappings.push({id,targetKey,label,targetCollection:'anime movies'});
      }
    }
    if(collectionId==='anime movies'){
      const parentIds=new Set();
      if(entry.parentAnimeId)parentIds.add(String(entry.parentAnimeId));
      const legacySeries=Array.isArray(entry.relatedSeries)?entry.relatedSeries:(typeof entry.relatedSeries==='string'&&entry.relatedSeries?[entry.relatedSeries]:[]);
      for(const id of legacySeries)if(id)parentIds.add(String(id));
      for(const parent of context.entries.filter(item=>personalCollectionId(item)==='anime')){
        const ownsChild=['relatedMovies','relatedOvas','relatedSpecials'].some(key=>Array.isArray(parent[key])&&parent[key].some(id=>String(id)===String(entry.id)));
        if(ownsChild)parentIds.add(String(parent.id));
      }
      if(parentIds.size===1){
        const parentId=[...parentIds][0],match=catalogLinkForPersonal(parentId,'anime');
        if(match)d.parentCatalogId=match.catalogId;
        else{
          const personal=context.entries.find(item=>String(item.id)===parentId);
          const title=personal?.title?' “'+personal.title+'”':'';
          warnings.push(warning('parentCatalogId','The Parent Anime'+title+' could not be matched to one unambiguous Master Catalog Anime entry; it was left unselected.'));
        }
      }else if(parentIds.size>1){
        warnings.push(warning('parentCatalogId','More than one Anime parent is linked to this entry. The relationship was left unselected for manual review.'));
      }
    }
    const seen=new Set();
    for(const link of mappings){
      const match=catalogLinkForPersonal(link.id,link.targetCollection);
      if(match){
        const identity=link.targetKey+'|'+match.catalogId;
        if(!seen.has(identity)){
          seen.add(identity);
          if(!d.relatedWorks[link.targetKey].includes(match.catalogId))d.relatedWorks[link.targetKey].push(match.catalogId);
        }
      }else{
        const personal=context.entries.find(item=>String(item.id)===String(link.id));
        const title=personal?.title?' “'+personal.title+'”':'';
        warnings.push(warning('relation:'+link.targetKey,'The linked '+link.label+title+' could not be matched to one unambiguous Master Catalog entry; it was left unselected.'));
      }
    }
  }
  async function hashDataUrl(dataUrl){
    const match=/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(String(dataUrl||''));
    if(!match)throw new Error('The personal image is not a supported PNG, JPEG, or WebP data URL.');
    if(!window.crypto?.subtle)throw new Error('Image identity checking is unavailable in this browser session.');
    const binary=atob(match[1].replace(/\s/g,'')),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const digest=await window.crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest)).map(value=>value.toString(16).padStart(2,'0')).join('');
  }
  async function prepareReviewArtwork(result){
    result.personalArtwork={cover:null,homeFeature:null};
    const inputs=result.artworkSource||{};
    if(!Object.values(inputs).some(Boolean))return;
    let verified=false;
    try{
      if(onlineCatalog()){libraryAssets=await loadLibraryOnline()}
      else{const data=await requestJson(apiBase+'/artwork-library?includeArchived=true',{headers:{'X-Archive-Catalog-Token':await getSession()}});
      libraryAssets=Array.isArray(data.assets)?data.assets:[]}
      verified=true;
    }catch(error){
      for(const slot of ['cover','homeFeature'])if(inputs[slot])
        result.warnings.push(warning(slot==='cover'?'coverArtwork':'homeFeatureArtwork','The Artwork Library could not be checked. Try again before selecting shared artwork.'));
    }
    for(const slot of ['cover','homeFeature']){
      const value=inputs[slot];
      if(!value)continue;
      const field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      if(/^https:\/\//i.test(value)){result.draft.artwork[slot]=value;continue}
      if(/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(value)){
        const asset=verified&&libraryAssets.find(item=>item.path===value&&item.active!==false);
        if(asset)result.draft.artwork[slot]=asset.path;
        else result.warnings.push(warning(field,'This artwork could not be confirmed in the Artwork Library.'));
        continue;
      }
      if(/^data:image\/(?:png|jpeg|webp);base64,/i.test(value)){
        let sha256='';
        try{sha256=await hashDataUrl(value)}catch{}
        const match=sha256&&verified&&libraryAssets.find(item=>item.sha256===sha256&&item.active!==false);
        if(match){result.draft.artwork[slot]=match.path;continue}
        result.personalArtwork[slot]={dataUrl:value,sha256,category:slot==='cover'?'card':'homeFeature'};
        continue;
      }
      result.warnings.push(warning(field,'This artwork source is unavailable and was not assigned.'));
    }
  }
  function sourceDraft(entry){
    const warnings=[],collectionId=personalCollectionId(entry);
    if(!collectionId)warnings.push(warning('collectionId','The source collection could not be identified from the four official collections.'));
    const d=newDraft();
    d.title=String(entry.title||'');
    d.collectionId=collectionId||'gaming';
    d.releaseDate=String(entry.releaseDate||'');
    d.releaseYear=Number(entry.releaseYear)||Number(String(entry.releaseDate||'').slice(0,4))||'';
    d.releaseNote=safeReleaseNote(entry,collectionId,warnings);
    d.mediaType=String(entry.mediaType||'');
    d.genres=Array.isArray(entry.genres)?entry.genres.filter(value=>typeof value==='string'):[];
    d.totalEpisodes=entryTotalEpisodes(entry)||'';
    d.episodeLengthMinutes=Number.isSafeInteger(Number(entry.episodeLengthMinutes))&&Number(entry.episodeLengthMinutes)>0?Number(entry.episodeLengthMinutes):'';
    d.maxCompletionTime=(collectionId==='gaming'||collectionId==='dlc')?canonicalMaxCompletion(entry.maxCompletionTime):'';
    d.fixedEdition=entryFixedEdition(entry,collectionId);
    d.fixedWatchTimeMinutes=entryFixedWatchTime(entry,collectionId);
    d.adaptationStatuses=Array.isArray(entry.adaptationStatuses)?[...entry.adaptationStatuses]:[];
    d.ongoingSeries=Boolean(entry.ongoingSeries);
    d.franchise=franchiseNameForEntry(entry);
    d.notes=String(entry.notes??'');
    const parentId=String(entry.parentGameId||'');
    if(parentId){
      const parent=context.entries.find(item=>String(item.id)===parentId),match=parent&&bestCatalogMatch(parent,'gaming');
      if(match)d.parentCatalogId=match.catalogId;
      else warnings.push(warning('parentCatalogId','The source DLC parent game'+(parent?.title?' “'+parent.title+'”':'')+' has no unambiguous Master Catalog match; search and select it if appropriate.'));
    }
    sourceRelationships(entry,collectionId,d,warnings);
    const unknown=Object.keys(entry).filter(key=>!knownPersonalFields.has(key)&&!personalOnlyFields.has(key));
    if(unknown.length)warnings.push(warning('sourceData','Unrecognized source fields were not copied pending review: '+unknown.join(', ')+'.'));
    return{draft:d,warnings,artworkSource:{cover:entry.artworkSourceModes?.cover==='default'?'':typeof entry.coverImage==='string'?entry.coverImage:'',homeFeature:entry.artworkSourceModes?.homeFeature==='default'?'':typeof entry.homeFeatureImage==='string'?entry.homeFeatureImage:''},personalArtwork:{cover:null,homeFeature:null}};
  }
  async function openPersonalPicker(){
    const entries=context.entries.filter(entry=>personalCollectionId(entry));
    const picker=document.createElement('dialog');
    picker.className='catalog-management-dialog catalog-management-picker';
    picker.innerHTML='<section><header><div><h2>From My Collection</h2><p>Select a personal entry to prepare an independent shared draft. Nothing is changed in your archive.</p></div><button type="button" data-picker-close aria-label="Close">×</button></header><label class="catalog-management-picker-search">Search personal entries<input type="search" data-personal-search placeholder="Search by title…"></label><div class="catalog-management-picker-list" data-personal-list role="region" aria-label="Personal archive entries" tabindex="0"></div></section>';
    document.body.append(picker);
    const searchInput=picker.querySelector('[data-personal-search]'),list=picker.querySelector('[data-personal-list]');
    const draw=()=>{
      const query=normalize(searchInput.value),rows=entries.filter(entry=>!query||normalize(entry.title).includes(query))
        .sort((a,b)=>String(a.title).localeCompare(String(b.title),undefined,{sensitivity:'base'}));
      list.innerHTML=rows.length?rows.map(entry=>'<button type="button" class="catalog-management-picker-row" data-source-id="'+esc(entry.id)+'"><strong>'+esc(entry.title)+'</strong><small>'+esc(labelFor(personalCollectionId(entry)))+'</small></button>').join(''):'<p class="catalog-management-empty">No matching entries.</p>';
    };
    draw();
    searchInput.addEventListener('input',draw);
    picker.addEventListener('click',async event=>{
      if(event.target.closest('[data-picker-close]')){picker.close();picker.remove();return}
      const button=event.target.closest('[data-source-id]');
      if(!button)return;
      const entry=entries.find(item=>item.id===button.dataset.sourceId);
      if(!entry)return;
      picker.close();picker.remove();
      const result=sourceDraft(entry);
      await prepareReviewArtwork(result);
      showEditor(result.draft,'Review',result.warnings,{mode:'catalog-review',isPersonalReview:true,personalArtwork:result.personalArtwork});
    });
    picker.addEventListener('close',()=>picker.remove());
    picker.showModal();
  }
  function currentDraftFromForm(form){
    const d=editorState.draft,values=new FormData(form);
    const raw=name=>String(values.get(name)??''),get=name=>raw(name).trim();
    const array=key=>[...form.querySelectorAll('[name="'+key+'"]:checked')].map(input=>input.value);
    d.title=get('title');
    d.collectionId=selectedCatalogCollectionId(form)||d.collectionId;
    const dateText=raw('releaseDate'),normalizedDate=typeof window.normalizeReleaseDate==='function'?window.normalizeReleaseDate(dateText):null;
    if(d.collectionId==='anime'){delete d.releaseDate}
    else{d.releaseDate=normalizedDate||dateText;d.releaseYear=get('releaseYear')?Number(get('releaseYear')):null;if(normalizedDate)d.releaseYear=Number(normalizedDate.slice(0,4))}
    if(d.collectionId==='dlc'||d.collectionId==='anime movies')delete d.releaseNote;else d.releaseNote=raw('releaseNote');
    const submittedMediaType=get('mediaType');
    if(reviewRuleRelevant('mediaType',d.collectionId,normalize(submittedMediaType)))d.mediaType=submittedMediaType;
    const mediaType=normalize(d.mediaType);
    if(reviewRuleRelevant('genres',d.collectionId,mediaType))d.genres=array(d.collectionId==='anime'?'animeGenres':'genres');
    if(reviewRuleRelevant('totalEpisodes',d.collectionId,mediaType))d.totalEpisodes=get('catalogTotalEpisodes')?Number(get('catalogTotalEpisodes')):null;
    if(reviewRuleRelevant('episodeLengthMinutes',d.collectionId,mediaType))d.episodeLengthMinutes=get('episodeLengthMinutes')?Number(get('episodeLengthMinutes')):null;
    d.maxCompletionTime=reviewRuleRelevant('maxCompletionTime',d.collectionId,mediaType)?canonicalMaxCompletion(get('catalogMaxCompletionTime')):'';
    if(reviewRuleRelevant('adaptationStatuses',d.collectionId,mediaType)){
      d.adaptationStatuses=array('adaptationStatuses');
      d.ongoingSeries=values.has('ongoingSeries');
    }
    if(d.collectionId==='dlc')d.parentCatalogId=get('parentGameId')||null;
    else if(d.collectionId==='anime movies')d.parentCatalogId=get('parentAnimeId')||null;
    else d.parentCatalogId=null;
    d.franchise=get('franchiseId').slice(0,100);
    d.notes=raw('notes');
    d.relatedWorks=Object.fromEntries(['movies','ovas','specials','series'].map(key=>[key,[...new Set(editorState.draft.relatedWorks?.[key]||[])]]));
    d.artwork={...d.artwork};
    return d;
  }
  async function fileAsDataURL(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(new Error('Artwork could not be read.'));reader.readAsDataURL(file)})}
  function isExactDuplicate(candidate,record){
    if(candidate.collectionId!==getCollectionId(record.collectionId)||normalize(candidate.title)!==normalize(record.title))return false;
    const typeA=normalize(candidate.mediaType),typeB=normalize(record.mediaType);
    if(typeA&&typeB&&typeA!==typeB)return false;
    if(candidate.parentCatalogId&&record.parentCatalogId&&candidate.parentCatalogId!==record.parentCatalogId)return false;
    const editionA=normalize(candidate.editionVersion||candidate.edition||candidate.version);
    const editionB=normalize(record.editionVersion||record.edition||record.version);
    if(editionA!==editionB&&(editionA||editionB))return false;
    const yearA=Number(candidate.releaseYear)||Number(String(candidate.releaseDate||'').slice(0,4))||null;
    const yearB=Number(record.releaseYear)||Number(String(record.releaseDate||'').slice(0,4))||null;
    return !(yearA&&yearB&&yearA!==yearB)
  }function duplicateMatches(draft){
    const exact=[],possible=[],title=normalize(draft.title);
    if(!title)return{exact,possible};
    const candidate={...draft,releaseYear:Number(draft.releaseYear)||Number(String(draft.releaseDate||'').slice(0,4))||null};
    for(const record of catalog){
      if(draft.catalogId&&record.catalogId===draft.catalogId)continue;
      if(getCollectionId(record.collectionId)!==draft.collectionId)continue;
      if(normalize(record.title)!==title)continue;
      if(isExactDuplicate(candidate,record))exact.push(record);
      else possible.push({record,score:1})
    }
    return{exact,possible}
  }function duplicateMarkup(matches){const rows=[...matches.exact.map(record=>({record,kind:'Same catalog identity'})),...matches.possible.map(item=>({record:item.record,kind:'Possible match'}))];return `<strong>Review possible duplicates before publishing</strong><ul>${rows.map(({record,kind})=>`<li><span><b>${esc(kind)}:</b> ${esc(record.title)} · ${esc(labelFor(getCollectionId(record.collectionId)))}${record.releaseYear?` · ${esc(record.releaseYear)}`:''}</span><button type="button" data-catalog-action="inspect-match" data-catalog-id="${esc(record.catalogId)}">Inspect record</button></li>`).join('')}</ul>${matches.exact.length?'<p>A confirmed matching identity already exists. Edit the existing catalog record instead of creating a duplicate.</p>':`<label class="catalog-management-check"><input type="checkbox" data-duplicate-review> I reviewed these possible matches.</label><button type="button" data-confirm-possible-duplicate>Continue after review</button>`}`}
    let activeCatalogInspector=null;
  function appendCatalogInspectorField(list,label,value){
    const text=String(value??'').trim();if(!text)return;
    const term=document.createElement('dt'),detail=document.createElement('dd');
    term.textContent=label;detail.textContent=text;list.append(term,detail);
  }
  function catalogInspectorArtworkSource(value){
    if(typeof value!=='string')return'';
    if(/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(value))return'./catalog/'+value;
    if(/^data:image\/(?:png|jpeg|webp);base64,/i.test(value))return value;
    return'';
  }
  function setCatalogInspectorStatus(message){
    const status=dialog?.querySelector('[data-editor-status]');
    if(status)status.textContent=message;
  }
  function openCatalogInspector(record,trigger){
    const parent=dialog;
    if(!record||!parent?.open){
      setCatalogInspectorStatus('This catalog record could not be opened. Your publishing draft is unchanged.');
      if(parent?.open&&trigger?.isConnected)trigger.focus({preventScroll:true});
      return false;
    }
    const inspection=document.createElement('dialog');
    inspection.className='catalog-management-dialog catalog-record-inspector-dialog';
    inspection.setAttribute('aria-labelledby','catalog-record-inspector-title');
    const panel=document.createElement('section');panel.className='catalog-record-inspector';
    const header=document.createElement('header');header.className='catalog-record-inspector-header';
    const headingGroup=document.createElement('div'),eyebrow=document.createElement('p'),heading=document.createElement('h2');
    eyebrow.className='catalog-record-inspector-eyebrow';eyebrow.textContent='CATALOG RECORD';
    heading.id='catalog-record-inspector-title';heading.textContent=String(record.title||'Untitled catalog record');
    headingGroup.append(eyebrow,heading);
    const close=document.createElement('button');close.type='button';close.className='catalog-record-inspector-close';
    close.setAttribute('aria-label','Close record inspection');close.textContent='×';
    header.append(headingGroup,close);panel.append(header);
    const body=document.createElement('div');body.className='catalog-record-inspector-body';
    const fields=document.createElement('dl');fields.className='catalog-record-inspector-fields';
    appendCatalogInspectorField(fields,'Collection',labelFor(getCollectionId(record.collectionId)));
    appendCatalogInspectorField(fields,'Catalog ID',record.catalogId);
    const publication=record.publicationStatus||((record.isPublished===false||record.published===false)?'Unpublished':'Published');
    appendCatalogInspectorField(fields,'Publication',publication);
    appendCatalogInspectorField(fields,'Release date',record.releaseDate||record.releaseYear);
    appendCatalogInspectorField(fields,'Media type',record.mediaType);
    appendCatalogInspectorField(fields,'Franchise',catalogFranchiseName(record));
    appendCatalogInspectorField(fields,'Maximum completion time',canonicalMaxCompletion(record.maxCompletionTime));
    appendCatalogInspectorField(fields,'Edition / version',record.editionVersion||record.edition||record.version);
    const parentRecord=record.parentCatalogId?catalog.find(item=>item.catalogId===record.parentCatalogId):null;
    appendCatalogInspectorField(fields,'Parent',parentRecord?.title||record.parentCatalogId);
    appendCatalogInspectorField(fields,'Genres',Array.isArray(record.genres)?record.genres.join(', '):record.genres);
    body.append(fields);
    const artwork=document.createElement('div');artwork.className='catalog-record-inspector-artwork';
    for(const[slot,label]of [['cover','Card Artwork'],['homeFeature','Home Feature Artwork']]){
      const figure=document.createElement('figure'),caption=document.createElement('figcaption');
      figure.className='catalog-record-inspector-artwork-slot';caption.textContent=label;
      const source=catalogInspectorArtworkSource(record.artwork?.[slot]);
      if(source){const image=document.createElement('img');image.src=source;image.alt=label+' for '+String(record.title||'catalog record');figure.append(image)}
      else{const empty=document.createElement('p');empty.textContent='No artwork assigned';figure.append(empty)}
      figure.append(caption);artwork.append(figure);
    }
    body.append(artwork);
    const notes=String(record.notes||record.info||record.description||'').trim();
    if(notes){const section=document.createElement('section');section.className='catalog-record-inspector-notes';const label=document.createElement('h3');label.textContent='Information';const content=document.createElement('p');content.textContent=notes;section.append(label,content);body.append(section)}
    panel.append(body);inspection.append(panel);
    close.addEventListener('click',()=>{if(inspection.open)inspection.close()});
    inspection.addEventListener('close',()=>{
      inspection.remove();
      if(activeCatalogInspector===inspection)activeCatalogInspector=null;
      if(parent.open&&trigger?.isConnected)trigger.focus({preventScroll:true});
    },{once:true});
    activeCatalogInspector=inspection;
    document.body.append(inspection);
    try{
      inspection.showModal();
      close.focus({preventScroll:true});
      return true;
    }catch(error){
      if(inspection.open)inspection.close();else inspection.remove();
      if(activeCatalogInspector===inspection)activeCatalogInspector=null;
      if(parent.open&&trigger?.isConnected)trigger.focus({preventScroll:true});
      setCatalogInspectorStatus('The catalog record could not be inspected. Your publishing draft is unchanged.');
      return false;
    }
  }function personalArtworkForSlot(slot){
    const candidate=editorState?.personalArtwork?.[slot],draftValue=editorState?.draft?.artwork?.[slot];
    const dataUrl=typeof candidate==='string'?candidate:candidate?.dataUrl||
      (typeof draftValue==='string'&&draftValue.startsWith('data:')?draftValue:'');
    if(!dataUrl)return null;
    return{dataUrl,sha256:candidate?.sha256||'',category:candidate?.category||(slot==='cover'?'card':'homeFeature')};
  }
  function pendingPersonalArtworkSlots(){return['cover','homeFeature'].filter(slot=>personalArtworkForSlot(slot))}
  function ensureArtworkApprovalDialog(){
    if(artworkApprovalDialog?.isConnected)return artworkApprovalDialog;
    artworkApprovalDialog=document.createElement('dialog');
    artworkApprovalDialog.className='catalog-artwork-approval-dialog';
    artworkApprovalDialog.setAttribute('aria-labelledby','catalog-artwork-approval-title');
    artworkApprovalDialog.innerHTML='<section class="catalog-artwork-approval"><header><h2 id="catalog-artwork-approval-title">Add artwork to the Artwork Library?</h2></header><p>This entry contains personal artwork. Choose which images to add to the shared library and assign before publishing.</p><div class="catalog-artwork-approval-slots" data-artwork-approval-slots></div><p class="catalog-artwork-approval-status" data-artwork-approval-status role="status" aria-live="polite"></p><footer><button type="button" data-approval-import>Add Artwork &amp; Publish</button><button type="button" data-approval-without>Publish Without Artwork</button><button type="button" data-approval-cancel>Cancel</button></footer></section>';
    artworkApprovalDialog.addEventListener('click',onArtworkApprovalClick);
    artworkApprovalDialog.addEventListener('change',onArtworkApprovalChange);
    artworkApprovalDialog.addEventListener('cancel',event=>{if(editorState?.artworkApproval?.busy)event.preventDefault()});
    artworkApprovalDialog.addEventListener('close',()=>{if(editorState?.artworkApproval&&!editorState.artworkApproval.busy)editorState.artworkApproval=null});
    document.body.append(artworkApprovalDialog);
    return artworkApprovalDialog;
  }
  function renderArtworkApproval(){
    const modal=ensureArtworkApprovalDialog(),state=editorState?.artworkApproval;
    if(!modal||!state)return;
    const editing=editorState.mode==='catalog-edit',operation=editing?'save changes':'publishing';
    modal.querySelector('#catalog-artwork-approval-title').textContent=editing?'Add artwork to the Artwork Library and save changes?':'Add artwork to the Artwork Library?';
    modal.querySelector('.catalog-artwork-approval > p').textContent=editing?'This entry contains personal artwork. Choose which images to add to the shared library and assign to these changes before saving.':'This entry contains personal artwork. Choose which images to add to the shared library and assign before publishing.';
    const host=modal.querySelector('[data-artwork-approval-slots]');
    host.innerHTML=Object.entries(state.items).map(([slot,item])=>{
      const label=slot==='cover'?'Card Artwork · 2:3':'Home Feature Artwork · 16:9',complete=item.status==='complete';
      const checked=complete||state.selectedSlots.includes(slot),disabled=complete||state.busy;
      const note=complete?'Added to the library and assigned to this draft.':item.error?esc(item.error):'';
      return'<article class="catalog-artwork-approval-item"><div class="catalog-artwork-approval-preview catalog-artwork-approval-preview--'+slot+'"><img src="'+esc(item.dataUrl)+'" alt="Preview of '+esc(label)+'" decoding="async"></div><strong>'+esc(label)+'</strong><label><input type="checkbox" data-approval-slot="'+slot+'" '+(checked?'checked ':'')+(disabled?'disabled':'')+'> Include this image</label>'+(note?'<small class="'+(item.error?'is-error':'is-ready')+'">'+note+'</small>':'')+'</article>';
    }).join('');
    const status=modal.querySelector('[data-artwork-approval-status]');
    status.textContent=state.message||'';
    const retry=Object.values(state.items).some(item=>item.status==='failed');
    modal.querySelector('[data-approval-import]').textContent=retry?(editing?'Retry Artwork & Save Changes':'Retry Artwork & Publish'):(editing?'Add Artwork & Save Changes':'Add Artwork & Publish');
    modal.querySelector('[data-approval-without]').textContent=retry?(editing?'Save Changes Without Failed Artwork':'Publish Without Failed Artwork'):(editing?'Save Changes Without Artwork':'Publish Without Artwork');
    modal.querySelector('[data-approval-import]').setAttribute('aria-label',editing?'Add selected artwork and save changes':'Add selected artwork and publish');
    modal.querySelector('[data-approval-without]').setAttribute('aria-label',editing?'Save changes without remaining personal artwork':'Publish without remaining personal artwork');
    modal.dataset.operation=operation;
    updateArtworkApprovalActions();
  }
  function updateArtworkApprovalActions(){
    const modal=artworkApprovalDialog,state=editorState?.artworkApproval;if(!modal||!state)return;
    const checked=[...modal.querySelectorAll('[data-approval-slot]:checked')].some(input=>state.items[input.dataset.approvalSlot]?.status!=='complete');
    modal.querySelector('[data-approval-import]').disabled=state.busy||!checked;
    modal.querySelector('[data-approval-without]').disabled=state.busy;
    modal.querySelector('[data-approval-cancel]').disabled=state.busy;
  }
  function openArtworkApproval(){
    const slots=pendingPersonalArtworkSlots();if(!slots.length)return false;
    editorState.artworkApproval={items:Object.fromEntries(slots.map(slot=>[slot,{...personalArtworkForSlot(slot),status:'pending',error:''}])),selectedSlots:[...slots],busy:false,message:''};
    const modal=ensureArtworkApprovalDialog();renderArtworkApproval();if(!modal.open)modal.showModal();
    return true;
  }
  async function importApprovedArtwork(slot,item){
    const digest=item.sha256||await hashDataUrl(item.dataUrl);
    if(onlineCatalog()){
      if(window.archiveOnline?.isDeveloper!==true)throw new Error('Adding artwork needs a developer account.');
      const url=await window.archiveOnline.uploadStorageObject(`catalog/library-${item.category==='homeFeature'?'home-feature':'card'}-${digest.slice(0,24)}`,item.dataUrl);
      const asset={path:url,url,storagePath:storagePathFromUrl(url),categories:[item.category],usedBy:[],active:true,online:true,sha256:digest,size:0,width:0,height:0};
      libraryAssets=[...libraryAssets.filter(existing=>existing.path!==asset.path),asset];
      editorState.draft.artwork={...editorState.draft.artwork,[slot]:url};
      editorState.personalArtwork[slot]=null;item.status='complete';item.error='';item.sha256=digest;
      const field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      editorState.reviewWarnings=editorState.reviewWarnings.filter(row=>row.field!==field);
      setCatalogArtworkPreview(slot);
      const clear=dialog?.querySelector('[data-picker-clear="'+slot+'"]');if(clear)clear.hidden=false;
      const oldWarning=dialog?.querySelector('[data-review-warning="'+field+'"]');
      if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
      return;
    }
    const payload=await requestJson(apiBase+'/artwork-library',{
      method:'POST',
      headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},
      body:JSON.stringify({action:'upload',category:item.category,dataUrl:item.dataUrl})
    });
    const asset=payload.asset;
    if(!asset||!/^artwork\/[a-f0-9]{64}\.(?:webp|png|jpg)$/i.test(asset.path||'')||
      !/^[a-f0-9]{64}$/i.test(asset.sha256||'')||asset.sha256.toLowerCase()!==digest.toLowerCase()||
      asset.active===false||!Array.isArray(asset.categories)||!asset.categories.includes(item.category))
      throw new Error('The Artwork Library did not verify this image, so it was not assigned.');
    libraryAssets=[...libraryAssets.filter(existing=>existing.path!==asset.path),asset];
    editorState.draft.artwork={...editorState.draft.artwork,[slot]:asset.path};
    editorState.personalArtwork[slot]=null;
    item.status='complete';item.error='';item.sha256=digest;
    const field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
    editorState.reviewWarnings=editorState.reviewWarnings.filter(row=>row.field!==field);
    setCatalogArtworkPreview(slot);
    const clear=dialog?.querySelector('[data-picker-clear="'+slot+'"]');if(clear)clear.hidden=false;
    const oldWarning=dialog?.querySelector('[data-review-warning="'+field+'"]');
    if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
  }
  async function submitArtworkApproval(){
    const state=editorState?.artworkApproval,modal=artworkApprovalDialog;if(!state||!modal||state.busy)return;
    const editing=editorState.mode==='catalog-edit',operation=editing?'save changes':'publish';
    const selected=[...modal.querySelectorAll('[data-approval-slot]:checked')].map(input=>input.dataset.approvalSlot).filter(slot=>state.items[slot]?.status!=='complete');
    if(!selected.length){state.message='Select at least one image to add, or '+operation+' without the new artwork.';renderArtworkApproval();return}
    state.selectedSlots=selected;state.busy=true;state.message='Adding approved artwork before '+operation+'…';renderArtworkApproval();
    const failures=[];
    for(const slot of selected){
      const item=state.items[slot];if(!item)continue;
      try{await importApprovedArtwork(slot,item);item.status='complete';item.error=''}
      catch(failure){item.status='failed';item.error=failure.message||'This image could not be added.';failures.push(slot)}
    }
    state.busy=false;
    if(failures.length){state.message='Artwork was not fully imported. The catalog entry has not been '+(editing?'saved':'published')+'. Retry the failed image, '+(editing?'save changes':'publish')+' without the remaining artwork, or cancel.';renderArtworkApproval();return}
    const omitted=pendingPersonalArtworkSlots().length>0;
    finishArtworkApproval(omitted);
  }
  function finishArtworkApproval(omitRemaining){
    if(!editorState)return;
    for(const slot of ['cover','homeFeature']){
      const personal=personalArtworkForSlot(slot);
      if(personal){if(String(editorState.draft.artwork?.[slot]||'').startsWith('data:'))editorState.draft.artwork[slot]=null;editorState.personalArtwork[slot]=null;setCatalogArtworkPreview(slot)}
    }
    editorState.artworkOmitted=Boolean(editorState.artworkOmitted||omitRemaining);
    editorState.artworkApproval=null;
    if(artworkApprovalDialog?.open)artworkApprovalDialog.close();
    const form=dialog?.querySelector('#entry-form');if(form)form.requestSubmit();
  }
  function onArtworkApprovalClick(event){
    const button=event.target.closest('button');if(!button||!artworkApprovalDialog?.contains(button)||!editorState?.artworkApproval)return;
    if(button.matches('[data-approval-cancel]')){if(editorState.artworkApproval.busy)return;editorState.artworkApproval=null;artworkApprovalDialog.close();dialog?.querySelector('[data-editor-submit]')?.focus();return}
    if(button.matches('[data-approval-without]')){finishArtworkApproval(true);return}
    if(button.matches('[data-approval-import]'))void submitArtworkApproval();
  }
  function onArtworkApprovalChange(event){
    if(event.target.matches('[data-approval-slot]')&&editorState?.artworkApproval){
      const selected=new Set([...artworkApprovalDialog.querySelectorAll('[data-approval-slot]:checked')].map(input=>input.dataset.approvalSlot));
      editorState.artworkApproval.selectedSlots=[...selected];editorState.artworkApproval.message='';updateArtworkApprovalActions();
    }
  }
  async function onEditorSubmit(event){
    event.preventDefault();
    const form=event.target,status=form.querySelector('[data-editor-status]'),button=form.querySelector('[data-editor-submit]');
    const dateInput=form.elements.namedItem('releaseDate');if(dateInput)updateCatalogDate(dateInput);
    if(!form.reportValidity())return;
    {const maxRaw=String(form.elements.namedItem('catalogMaxCompletionTime')?.value||'').trim(),maxCollection=selectedCatalogCollectionId(form);
     if(maxRaw&&(maxCollection==='gaming'||maxCollection==='dlc')&&parseMaxCompletion(maxRaw)===null){if(status)status.textContent='Maximum Completion Time: Enter a time like 0H, 25H or 25H 30M.';form.elements.namedItem('catalogMaxCompletionTime')?.focus();return}}
    if(editorState.artworkLookupPending){if(status)status.textContent='Checking whether the existing image is already in the Artwork Library. Please wait before saving.';return}
    const draft=currentDraftFromForm(form),omittedPersonalArtwork=Boolean(editorState.artworkOmitted);
    if(button)button.disabled=false;
    if(status)status.textContent='Checking catalog identity…';
    const matches=duplicateMatches(draft);
    if(!draft.catalogId&&matches.exact.length){form.dataset.duplicateAcknowledged='';const panel=form.querySelector('[data-duplicate-panel]');panel.innerHTML=duplicateMarkup(matches);panel.hidden=false;if(status)status.textContent='A matching record exists; no duplicate was created.';return}
    if(!draft.catalogId&&matches.possible.length&&form.dataset.duplicateAcknowledged!=='true'){const panel=form.querySelector('[data-duplicate-panel]');panel.innerHTML=duplicateMarkup(matches);panel.hidden=false;if(status)status.textContent='Review the possible matches before publishing.';return}
    if(pendingPersonalArtworkSlots().length){if(status)status.textContent=editorState.mode==='catalog-edit'?'Choose how to handle the new artwork before saving changes.':'Choose how to handle the new artwork before publishing.';openArtworkApproval();return}
    if(!onlineCatalog()&&Object.values(draft.artwork||{}).some(value=>String(value||'').startsWith('data:'))){if(status)status.textContent='Personal artwork must be approved through the Artwork Library before it can be assigned.';return}
    if(button)button.disabled=true;
    try{
      if(status)status.textContent=omittedPersonalArtwork?'Saving the catalog entry without sharing or assigning personal artwork…':editorState.mode==='catalog-edit'?'Saving changes to the Master Catalog…':'Saving to the local Master Catalog…';
      if(onlineCatalog()){
        const record={...structuredClone(draft),catalogId:draft.catalogId||('cat-'+(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36))),published:draft.published!==false};
        await saveCatalogRecordOnline(record);
        const index=catalog.findIndex(item=>item.catalogId===record.catalogId);
        if(index>=0)catalog[index]=record;else catalog.push(record);
      }else{
        const payload=await requestJson(`${apiBase}/entry`,{method:'POST',headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},body:JSON.stringify({action:'save',expectedRevision:revision,entry:draft})});
        catalog=payload.entries;revision=payload.revision;
      }
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
      error=omittedPersonalArtwork?(editorState.mode==='catalog-edit'?'Catalog changes saved without sharing or assigning the new personal artwork.':'Catalog entry saved without sharing or assigning the new personal artwork.'):'';
      renderCounters();renderList();renderStatus();dialog.close();
    }catch(error){if(error.status===409&&error.code!=='CATALOG_DUPLICATE')await loadCatalog();if(status)status.textContent=error.message;if(error.duplicate){const panel=form.querySelector('[data-duplicate-panel]');panel.innerHTML=duplicateMarkup({exact:[catalog.find(item=>item.catalogId===error.duplicate.catalogId)||error.duplicate],possible:[]});panel.hidden=false}button.disabled=false}
  }
  async function onDialogClick(event){
    if(!editorState)return;
    if(event.target.closest('[data-close="editor"]')){event.preventDefault();event.stopImmediatePropagation();dialog.close();return}
    const toggle=event.target.closest('[data-picker-toggle]');
    if(toggle){event.preventDefault();event.stopImmediatePropagation();await openAssetChooser(toggle.dataset.pickerToggle);return}
    const upload=event.target.closest('[data-picker-upload]');
    if(upload){event.preventDefault();event.stopImmediatePropagation();const input=dialog.querySelector(upload.dataset.pickerUpload==='cover'?'#cover-file':'#home-feature-file');if(input){input.value='';input.click()}return}
    const artworkRemove=event.target.closest('#remove-cover,#remove-home-feature');
    if(artworkRemove){
      const slot=artworkRemove.id==='remove-cover'?'cover':'homeFeature',field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      editorState.artworkChoiceVersion[slot]++;
      editorState.draft.artwork={...editorState.draft.artwork,[slot]:null};
      editorState.personalArtwork[slot]=null;
      editorState.reviewWarnings=editorState.reviewWarnings.filter(item=>item.field!==field);
      setCatalogArtworkPreview(slot);
      const oldWarning=dialog.querySelector('[data-review-warning="'+field+'"]');
      if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
      return;
    }
    const clear=event.target.closest('[data-picker-clear]');
    if(clear){
      event.preventDefault();event.stopImmediatePropagation();
      const slot=clear.dataset.pickerClear,field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      editorState.artworkChoiceVersion[slot]++;
      editorState.draft.artwork={...editorState.draft.artwork,[slot]:null};
      editorState.personalArtwork[slot]=null;
      editorState.reviewWarnings=editorState.reviewWarnings.filter(item=>item.field!==field);
      setCatalogArtworkPreview(slot);
      clear.hidden=true;
      const oldWarning=dialog.querySelector('[data-review-warning="'+field+'"]');
      if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
      return;
    }
    const choice=event.target.closest('[data-art-asset-select]');
    if(choice){
      event.preventDefault();event.stopImmediatePropagation();
      const slot=choice.dataset.artSlot,assetPath=choice.dataset.artPath,field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      editorState.artworkChoiceVersion[slot]++;
      editorState.draft.artwork={...editorState.draft.artwork,[slot]:assetPath};
      editorState.personalArtwork[slot]=null;
      editorState.reviewWarnings=editorState.reviewWarnings.filter(item=>item.field!==field);
      setCatalogArtworkPreview(slot);
      dialog.querySelector('[data-art-picker="'+slot+'"]').hidden=true;
      const clear=dialog.querySelector('[data-picker-clear="'+slot+'"]');
      if(clear)clear.hidden=false;
      const oldWarning=dialog.querySelector('[data-review-warning="'+field+'"]');
      if(oldWarning)oldWarning.outerHTML=fieldWarningMarkup(field);
      return;
    }
    const option=event.target.closest('[data-relation-option]');
    if(option){
      const key=option.dataset.relationKey;
      editorState.pendingRelations[key]=option.dataset.catalogId;
      renderRelationResults(key);
      return;
    }
    const add=event.target.closest('[data-relation-add]');
    if(add){
      const key=add.dataset.relationAdd,id=editorState.pendingRelations[key];
      if(!id||!relationRows(key).some(item=>item.catalogId===id)||relationIds(key).includes(id))return;
      if(key==='parentGame')editorState.draft.parentCatalogId=id;
      else editorState.draft.relatedWorks[key]=[...relationIds(key),id];
      editorState.pendingRelations[key]='';
      const input=dialog.querySelector('[data-relation-search="'+key+'"]');
      if(input)input.value='';
      refreshRelationControl(key);
      return;
    }
    const remove=event.target.closest('[data-relation-remove]');
    if(remove){
      const key=remove.dataset.relationKey,id=remove.dataset.catalogId;
      if(key==='parentGame')editorState.draft.parentCatalogId='';
      else editorState.draft.relatedWorks[key]=relationIds(key).filter(value=>value!==id);
      refreshRelationControl(key);
      return;
    }
    if(event.target.closest('[data-confirm-possible-duplicate]')){
      const checked=dialog.querySelector('[data-duplicate-review]')?.checked;
      if(!checked){dialog.querySelector('[data-editor-status]').textContent='Confirm that you reviewed the possible matches first.';return}
      dialog.querySelector('#entry-form').dataset.duplicateAcknowledged='true';
      dialog.querySelector('[data-editor-status]').textContent='Possible matches reviewed. Choose '+(editorState.mode==='catalog-edit'?'Save Changes':'Publish')+' to continue.';
      dialog.querySelector('[data-editor-submit]').focus();
      return;
    }
    const inspect=event.target.closest('[data-catalog-action="inspect-match"]');
    if(inspect){
      event.preventDefault();event.stopImmediatePropagation();
      const record=catalog.find(item=>item.catalogId===inspect.dataset.catalogId);
      openCatalogInspector(record,inspect);
      return;
    }
  }
  function personalArtworkMatch(record){
    if(!record)return null;
    const collectionId=getCollectionId(record.collectionId);
    const matches=context.entries.filter(entry=>{
      if(personalCollectionId(entry)!==collectionId)return false;
      const linked=bestCatalogMatch(entry,collectionId);
      return linked?.catalogId===record.catalogId&&((entry.coverImage&&entry.artworkSourceModes?.cover!=='default')||(entry.homeFeatureImage&&entry.artworkSourceModes?.homeFeature!=='default'));
    });
    return matches.length===1?matches[0]:null;
  }
  async function openEditor(record){
    const d=record?{...newDraft(),...structuredClone(record),catalogId:record.catalogId,genres:[...(record.genres||[])],
      relatedWorks:{movies:[],ovas:[],specials:[],series:[],...(record.relatedWorks||{})},
      artwork:{cover:record.artwork?.cover||null,homeFeature:record.artwork?.homeFeature||null},
      totalEpisodes:record.totalEpisodes||'',episodeLengthMinutes:record.episodeLengthMinutes||'',maxCompletionTime:canonicalMaxCompletion(record.maxCompletionTime)}:newDraft();
    const personalArtwork={cover:null,homeFeature:null},warnings=[];
    const source=personalArtworkMatch(record),artworkSource={
      cover:d.artwork.cover?'':String(source?.coverImage||''),
      homeFeature:d.artwork.homeFeature?'':String(source?.homeFeatureImage||'')
    };
    const artworkLookupPending=Object.values(artworkSource).some(Boolean);
    for(const slot of ['cover','homeFeature'])if(/^data:image\/(?:png|jpeg|webp);base64,/i.test(artworkSource[slot]))
      personalArtwork[slot]={dataUrl:artworkSource[slot],sha256:'',category:slot==='cover'?'card':'homeFeature'};
    showEditor(d,record?'Edit Catalog Entry':'Create Entry',warnings,{mode:record?'catalog-edit':'catalog-create',personalArtwork,artworkLookupPending});
    const activeState=editorState;
    if(!artworkLookupPending)return;
    const versions={...activeState.artworkChoiceVersion};
    const result={draft:d,warnings:[],artworkSource,personalArtwork:{cover:null,homeFeature:null}};
    try{await prepareReviewArtwork(result)}
    catch{for(const slot of ['cover','homeFeature'])if(artworkSource[slot])result.warnings.push(warning(slot==='cover'?'coverArtwork':'homeFeatureArtwork','The Artwork Library could not be checked. Personal artwork has not been imported.'))}
    if(editorState!==activeState||!dialog?.open)return;
    activeState.artworkLookupPending=false;
    const form=dialog.querySelector('#entry-form'),status=form?.querySelector('[data-editor-status]'),submit=form?.querySelector('[data-editor-submit]');
    for(const slot of ['cover','homeFeature']){
      if(activeState.artworkChoiceVersion[slot]!==versions[slot])continue;
      const field=slot==='cover'?'coverArtwork':'homeFeatureArtwork';
      activeState.draft.artwork[slot]=result.draft.artwork[slot]||null;
      activeState.personalArtwork[slot]=result.personalArtwork[slot]||null;
      activeState.reviewWarnings=activeState.reviewWarnings.filter(item=>item.field!==field);
      activeState.reviewWarnings.push(...result.warnings.filter(item=>item.field===field));
      setCatalogArtworkPreview(slot);
      const clear=form?.querySelector('[data-picker-clear="'+slot+'"]');if(clear)clear.hidden=!activeState.draft.artwork[slot]&&!activeState.personalArtwork[slot];
    }
    if(submit)submit.disabled=false;
    if(status)status.textContent=result.warnings.map(item=>item.message).join(' ');
  }

  function collectionDuplicateGroups(entries){
    const groups=new Map();
    for(const entry of Array.isArray(entries)?entries:[]){
      const collectionId=personalCollectionId(entry),title=String(entry?.title||'').trim(),normalized=normalize(title);
      if(!collectionId||!normalized)continue;
      const key=collectionId+'|'+normalized;
      if(!groups.has(key))groups.set(key,{collectionId,titles:[]});
      groups.get(key).titles.push(title);
    }
    return [...groups.values()].filter(group=>group.titles.length>1)
      .sort((a,b)=>labelFor(a.collectionId).localeCompare(labelFor(b.collectionId))||a.titles[0].localeCompare(b.titles[0],undefined,{sensitivity:'base'}));
  }
  function findCollectionDuplicates(){
    const entries=Array.isArray(context.entries)?context.entries:[];
    const groups=collectionDuplicateGroups(entries);
    error='';
    if(!groups.length){
      bulkMessage=`Duplicate check: no duplicates found in your collection (${entries.length.toLocaleString()} entries scanned).`;
    }else{
      const lines=groups.map(group=>{
        const variants=[...new Set(group.titles)];
        return `\u2022 ${labelFor(group.collectionId)} \u00d7${group.titles.length}: ${variants.map(title=>`\u201c${title}\u201d`).join(' / ')}`;
      });
      bulkMessage=`Duplicate check: ${groups.length} duplicate group${groups.length===1?'':'s'} found in your collection (${entries.length.toLocaleString()} entries scanned):\n${lines.join('\n')}`;
    }
    renderStatus();
    if(typeof toast==='function')toast(groups.length?`Duplicate check: ${groups.length} duplicate group${groups.length===1?'':'s'} found \u2014 see the Master Catalog status above.`:'Duplicate check: no duplicates found in your collection.');
  }
  function bulkCatalogId(collectionId,title){
    // Deterministic id: re-running bulk add can never create a second copy.
    const key=collectionId+'|'+normalize(title);
    let hash=0xcbf29ce484222325n;
    for(let i=0;i<key.length;i++){hash^=BigInt(key.charCodeAt(i));hash=(hash*0x100000001b3n)&0xffffffffffffffffn}
    return 'bulk-'+hash.toString(16).padStart(16,'0');
  }
  async function bulkAddMyEntries(button){
    if(bulkRunning)return;
    if(!onlineCatalog()){error='Bulk Add works in online mode: sign in on the online site as developer, then run it there.';renderStatus();return}
    if(window.archiveOnline?.isDeveloper!==true){error='Bulk Add needs a developer account.';renderStatus();return}
    bulkRunning=true;error='';bulkMessage='Bulk Add: checking your collection against the Master Catalog…';renderStatus();
    const originalLabel=button?.textContent;
    if(button){button.disabled=true;button.textContent='Bulk Adding…'}
    try{
      await loadCatalog();
      const existingKeys=new Set(catalog.map(item=>getCollectionId(item.collectionId)+'|'+normalize(item.title)));
      const existingByKey=new Map();for(const item of catalog){const itemKey=getCollectionId(item.collectionId)+'|'+normalize(item.title);if(!existingByKey.has(itemKey))existingByKey.set(itemKey,item)}
      const freshByKey=new Map(),franchiseSync=new Map(),maxSync=new Map(),totalSync=new Map(),fixedSync=new Map();
      const existingById=new Map(catalog.map(item=>[String(item.catalogId),item]));
      const entries=Array.isArray(context.entries)?context.entries:[];
      const fresh=[];let skipped=0;const seenPersonalKeys=new Set(),duplicateSkipped=new Map();
      for(const entry of entries){
        const collectionId=personalCollectionId(entry),title=String(entry?.title||'').trim();
        if(!collectionId||!title){skipped++;continue}
        const linkedId=String(entry.masterCatalogId||entry.catalogSourceId||'').trim();
        const key=collectionId+'|'+normalize(title);
        const personalDuplicate=seenPersonalKeys.has(key);seenPersonalKeys.add(key);
        const linkedRecord=linkedId?existingById.get(linkedId):null;
        const linkedExact=!!linkedRecord&&getCollectionId(linkedRecord.collectionId)===collectionId&&normalize(linkedRecord.title)===normalize(title);
        if(existingKeys.has(key)||linkedExact){
          skipped++;
          const desiredFranchise=franchiseNameForEntry(entry),freshMatch=freshByKey.get(key);
          const franchiseUnknown=Boolean(entry.franchiseId)&&!desiredFranchise;
          /* v528: a Maximum Completion Time set in Edit entry syncs onto
             the existing catalog card on Bulk add (non-empty only, so
             untouched entries never clear a catalog max). */
          const desiredMax=(collectionId==='gaming'||collectionId==='dlc')?canonicalMaxCompletion(entry.maxCompletionTime):'';
          const desiredTotal=(collectionId==='anime'||collectionId==='anime movies')?entryTotalEpisodes(entry):null;
          const desiredEdition=entryFixedEdition(entry,collectionId),desiredWatch=entryFixedWatchTime(entry,collectionId);
          if(freshMatch){if(!freshMatch.franchise&&desiredFranchise)freshMatch.franchise=desiredFranchise;if(desiredMax&&!freshMatch.maxCompletionTime)freshMatch.maxCompletionTime=desiredMax;if(desiredTotal&&!freshMatch.totalEpisodes)freshMatch.totalEpisodes=desiredTotal;if(desiredEdition&&!freshMatch.fixedEdition)freshMatch.fixedEdition=desiredEdition;if(desiredWatch&&!freshMatch.fixedWatchTimeMinutes)freshMatch.fixedWatchTimeMinutes=desiredWatch}
          else{
            const existingRecord=linkedExact?linkedRecord:existingByKey.get(key);
            if(existingRecord&&!franchiseUnknown){
              const known=franchiseSync.get(existingRecord.catalogId);
              if(!known||(!known.franchise&&desiredFranchise))franchiseSync.set(existingRecord.catalogId,{record:existingRecord,franchise:desiredFranchise});
            }
            if(existingRecord&&desiredMax&&!maxSync.has(existingRecord.catalogId))maxSync.set(existingRecord.catalogId,{record:existingRecord,maxCompletionTime:desiredMax});
            if(existingRecord&&desiredTotal&&!totalSync.has(existingRecord.catalogId))totalSync.set(existingRecord.catalogId,{record:existingRecord,totalEpisodes:desiredTotal});
            if(existingRecord&&(desiredEdition||desiredWatch)&&!fixedSync.has(existingRecord.catalogId))fixedSync.set(existingRecord.catalogId,{record:existingRecord,fixedEdition:desiredEdition,fixedWatchTimeMinutes:desiredWatch});
          }
          if(personalDuplicate){
            const known=duplicateSkipped.get(key);
            if(known)known.extraCopies++;else duplicateSkipped.set(key,{title,collectionId,extraCopies:1});
          }
          continue;
        }
        existingKeys.add(key); // duplicates inside the collection itself add once
        const record={...newDraft(),
          catalogId:bulkCatalogId(collectionId,title),
          title,collectionId,
          releaseDate:String(entry.releaseDate||''),
          releaseYear:Number(entry.releaseYear)||Number(String(entry.releaseDate||'').slice(0,4))||'',
          releaseNote:safeReleaseNote(entry,collectionId,[]),
          mediaType:String(entry.mediaType||''),
          genres:Array.isArray(entry.genres)?entry.genres.filter(value=>typeof value==='string'):[],
          totalEpisodes:entryTotalEpisodes(entry)||'',
          episodeLengthMinutes:Number.isSafeInteger(Number(entry.episodeLengthMinutes))&&Number(entry.episodeLengthMinutes)>0?Number(entry.episodeLengthMinutes):'',
          maxCompletionTime:(collectionId==='gaming'||collectionId==='dlc')?canonicalMaxCompletion(entry.maxCompletionTime):'',
          fixedEdition:entryFixedEdition(entry,collectionId),
          fixedWatchTimeMinutes:entryFixedWatchTime(entry,collectionId),
          adaptationStatuses:Array.isArray(entry.adaptationStatuses)?[...entry.adaptationStatuses]:[],
          ongoingSeries:entry.ongoingSeries===true,
          franchise:franchiseNameForEntry(entry),
          notes:String(entry.notes||''),
          artwork:{cover:null,homeFeature:null},
          published:true};
        fresh.push({entry,record});freshByKey.set(key,record);
      }
      // Resolve parents/relations against existing catalog + this batch.
      const byPersonalId=new Map(fresh.map(({entry,record})=>[String(entry.id),record.catalogId]));
      const resolveLink=(personalId,targetCollection)=>{
        const direct=byPersonalId.get(String(personalId||''));
        if(direct)return direct;
        const linked=catalogLinkForPersonal(personalId,targetCollection);
        return linked?linked.catalogId:'';
      };
      for(const {entry,record} of fresh){
        if(record.collectionId==='dlc')record.parentCatalogId=resolveLink(entry.parentGameId,'gaming');
        if(record.collectionId==='anime movies')record.parentCatalogId=resolveLink(entry.parentAnimeId,'anime');
        const relations={movies:[entry.relatedMovies,'anime movies'],ovas:[entry.relatedOvas,'anime movies'],
          specials:[entry.relatedSpecials,'anime movies'],series:[entry.relatedSeries,'anime']};
        for(const [slot,[ids,target]] of Object.entries(relations)){
          record.relatedWorks[slot]=[...new Set((Array.isArray(ids)?ids:[])
            .map(id=>resolveLink(id,target)).filter(id=>id&&id!==record.catalogId))];
        }
      }
      let added=0,failed=0,artworkFailed=0;
      const total=fresh.length;
      const progress=()=>{bulkMessage=`Bulk Add: ${added+failed} / ${total} new entries processed (${skipped} already in catalog)…`;renderStatus();
        if(button)button.textContent=`Bulk Adding… ${added+failed}/${total}`};
      progress();
      // Upload artwork first (batches of 4); a failed image never blocks the entry.
      const artJobs=[];
      const localIndex=fresh.length?await localCatalogArtworkIndex():null;
      for(const {entry,record} of fresh){
        // Cover only (home feature stays personal/local). Default-mode
        // entries resolve their displayed local-catalog cover too.
        const resolved=await resolvePersonalCover(entry,record.collectionId,localIndex);
        if(!resolved)continue;
        // Links are hash-checked too: identical existing catalog art is
        // reused, never duplicated as a personal-folder link.
        if(resolved.kind==='link')artJobs.push({record,slot:'cover',suffix:'cover',linkUrl:resolved.value});
        else artJobs.push({record,slot:'cover',suffix:'cover',value:resolved.value});
      }
      const artResult=await uploadCatalogArtworkJobs(artJobs,catalog,message=>{
        bulkMessage='Bulk Add: '+message+'…';renderStatus();
      });
      artworkFailed+=artResult.failed;const artworkReused=artResult.reused;
      // Insert in chunks; ignore-duplicates makes re-runs and retries safe.
      for(let i=0;i<fresh.length;i+=100){
        const chunk=fresh.slice(i,i+100);
        try{
          await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{
            method:'POST',body:chunk.map(({record})=>recordToRow(record)),
            headers:{Prefer:'resolution=ignore-duplicates,return=minimal'}});
          added+=chunk.length;
        }catch(failure){
          // One bad row should not lose the chunk: retry entry by entry.
          for(const {record} of chunk){
            try{
              await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{
                method:'POST',body:[recordToRow(record)],
                headers:{Prefer:'resolution=ignore-duplicates,return=minimal'}});
              added++;
            }catch(single){failed++;console.warn('Bulk catalog add failed:',record.title,single.message)}
          }
        }
        progress();
      }
      // Sync franchise assignments onto existing catalog entries too:
      // the personal collection is the source of truth (assign, change,
      // or clear), so re-running bulk after tagging updates the catalog.
      let franchiseUpdated=0,franchiseFailed=0,maxUpdated=0,totalUpdated=0,fixedUpdated=0;
      const syncById=new Map();
      for(const {record,franchise} of franchiseSync.values())if(catalogFranchiseName(record)!==franchise)syncById.set(record.catalogId,{record,franchise});
      for(const {record,maxCompletionTime} of maxSync.values())if(canonicalMaxCompletion(record.maxCompletionTime)!==maxCompletionTime){const slot=syncById.get(record.catalogId)||{record};slot.maxCompletionTime=maxCompletionTime;syncById.set(record.catalogId,slot)}
      for(const {record,totalEpisodes} of totalSync.values())if(Number(record.totalEpisodes)!==totalEpisodes){const slot=syncById.get(record.catalogId)||{record};slot.totalEpisodes=totalEpisodes;syncById.set(record.catalogId,slot)}
      for(const {record,fixedEdition,fixedWatchTimeMinutes} of fixedSync.values()){const slot=syncById.get(record.catalogId)||{record};let changed=false;if(fixedEdition&&String(record.fixedEdition||'').trim()!==fixedEdition){slot.fixedEdition=fixedEdition;changed=true}if(fixedWatchTimeMinutes&&Number(record.fixedWatchTimeMinutes)!==fixedWatchTimeMinutes){slot.fixedWatchTimeMinutes=fixedWatchTimeMinutes;changed=true}if(changed)syncById.set(record.catalogId,slot)}
      const franchiseChanges=[...syncById.values()].map(({record,franchise,maxCompletionTime,totalEpisodes,fixedEdition,fixedWatchTimeMinutes})=>{const next={...structuredClone(record)};if(franchise!==undefined){next.franchise=franchise;franchiseUpdated++}if(maxCompletionTime!==undefined){next.maxCompletionTime=maxCompletionTime;maxUpdated++}if(totalEpisodes!==undefined){next.totalEpisodes=totalEpisodes;totalUpdated++}if(fixedEdition!==undefined||fixedWatchTimeMinutes!==undefined){if(fixedEdition!==undefined)next.fixedEdition=fixedEdition;if(fixedWatchTimeMinutes!==undefined)next.fixedWatchTimeMinutes=fixedWatchTimeMinutes;fixedUpdated++}return next});
      for(let i=0;i<franchiseChanges.length;i+=100){
        const chunk=franchiseChanges.slice(i,i+100);
        try{
          await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{
            method:'POST',body:chunk.map(record=>recordToRow(record)),
            headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
        }catch(failure){
          for(const record of chunk){
            try{
              await window.archiveOnline.restRequest('catalog_entries?on_conflict=id',{
                method:'POST',body:[recordToRow(record)],
                headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
            }catch(single){franchiseFailed++;const slot=syncById.get(record.catalogId);if(slot?.franchise!==undefined)franchiseUpdated--;if(slot?.maxCompletionTime!==undefined)maxUpdated--;if(slot?.totalEpisodes!==undefined)totalUpdated--;if(slot?.fixedEdition!==undefined||slot?.fixedWatchTimeMinutes!==undefined)fixedUpdated--;console.warn('Bulk franchise/max sync failed:',record.title,single.message)}
          }
        }
        bulkMessage=`Bulk Add: syncing franchise/max assignments…`;renderStatus();
      }
      await loadCatalog();
      const duplicateNote=duplicateSkipped.size?` In-collection duplicate${duplicateSkipped.size===1?'':'s'} skipped: ${[...duplicateSkipped.values()].map(item=>`\u201c${item.title}\u201d (${labelFor(item.collectionId)}${item.extraCopies>1?`, ${item.extraCopies} extra copies`:''})`).join('; ')}.`:'';
      bulkMessage=`Bulk Add complete: ${added} added, ${skipped} skipped (already in catalog)${failed?`, ${failed} failed`:''}${artworkReused?`, ${artworkReused} covers reused identical existing artwork`:''}${artworkFailed?`, ${artworkFailed} artwork uploads failed (entries added without that art)`:''}${franchiseUpdated?`, ${franchiseUpdated} franchise assignment${franchiseUpdated===1?'':'s'} synced`:''}${maxUpdated?`, ${maxUpdated} maximum completion time${maxUpdated===1?'':'s'} synced`:''}${totalUpdated?`, ${totalUpdated} maximum episode${totalUpdated===1?'':'s'} synced`:''}${fixedUpdated?`, ${fixedUpdated} fixed edition/watch time${fixedUpdated===1?'':'s'} synced`:''}${franchiseFailed?`, ${franchiseFailed} franchise/max syncs failed`:''}.${duplicateNote}`;
      error='';renderStatus();
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
      if(typeof toast==='function')toast(bulkMessage);
    }catch(failure){
      bulkMessage='';error='Bulk Add failed: '+failure.message;renderStatus();
    }finally{
      bulkRunning=false;
      if(button){button.disabled=false;button.textContent=originalLabel||'Bulk Add'}
    }
  }
  async function updatePublication(record,action){const verb=action==='unpublish'?'Unpublish':'Publish';const question=action==='unpublish'?`Unpublish “${record.title}”? It will no longer appear in public browsing or new imports. Existing personal copies remain unchanged.`:`Publish “${record.title}” to public Master Catalog browsing?`;if(!window.confirm(question))return;try{loading=true;renderStatus();if(onlineCatalog()){const next={...structuredClone(record),published:action!=='unpublish'};await saveCatalogRecordOnline(next);catalog=catalog.map(item=>item.catalogId===record.catalogId?next:item);renderCounters();renderList();error='';renderStatus()}else{const payload=await requestJson(`${apiBase}/entry`,{method:'POST',headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},body:JSON.stringify({action,expectedRevision:revision,catalogId:record.catalogId})});catalog=payload.entries;revision=payload.revision;renderCounters();renderList();error='';renderStatus()}}catch(failure){error=failure.message;renderStatus();if(failure.status===409)await loadCatalog()}finally{loading=false;renderStatus()}}
  /* v518: permanent Master Catalog delete (old renamed duplicates).
     Row only: artwork files are kept, they may be shared/deduped with the
     surviving entry and personal copies. Personal copies remain. */
  async function deleteCatalogEntry(record){
    if(!window.confirm(`Delete “${record.title}” from the Master Catalog permanently?\n\nThis cannot be undone. Existing personal copies remain unchanged.`))return;
    try{
      loading=true;renderStatus();
      if(onlineCatalog()){
        const deleted=await window.archiveOnline.restRequest(
          'catalog_entries?id=eq.'+encodeURIComponent(record.catalogId),
          {method:'DELETE',headers:{Prefer:'return=representation'}});
        if(!Array.isArray(deleted)||!deleted.length)throw new Error('The catalog entry was not deleted. It may already be gone, or delete permission is missing online.');
        catalog=catalog.filter(item=>item.catalogId!==record.catalogId);
      }else{
        const payload=await requestJson(`${apiBase}/entry`,{method:'POST',headers:{'Content-Type':'application/json','X-Archive-Catalog-Token':await getSession()},body:JSON.stringify({action:'delete',expectedRevision:revision,catalogId:record.catalogId})});
        catalog=payload.entries;revision=payload.revision;
      }
      renderCounters();renderList();error='';bulkMessage=`Deleted “${record.title}” from the Master Catalog.`;renderStatus();
      window.dispatchEvent(new CustomEvent('archive:master-catalog-updated'));
    }catch(failure){error=failure.message;renderStatus();if(failure.status===409)await loadCatalog()}
    finally{loading=false;renderStatus()}
  }
  async function onRootClick(event){const root=event.currentTarget,viewButton=event.target.closest('[data-catalog-view]');if(viewButton&&root.contains(viewButton)){setView(viewButton.dataset.catalogView);return}const artworkSelection=event.target.closest('[data-artwork-select]');if(artworkSelection&&root.contains(artworkSelection)){const assetPath=artworkSelection.dataset.artPath;if(selectedArtworkPath===assetPath){closeArtworkActionMenu(true);return}closeArtworkActionMenu();const asset=libraryAssets.find(item=>item.path===assetPath);if(!asset)return;selectedArtworkPath=assetPath;artworkSelection.closest('.catalog-artwork-card')?.classList.add('is-selected');openArtworkActionMenu(artworkSelection,asset);return}const categoryButton=event.target.closest('[data-artwork-category]');if(categoryButton&&root.contains(categoryButton)){libraryCategory=categoryButton.dataset.artworkCategory;selectedArtworkPath='';root.querySelectorAll('[data-artwork-category]').forEach(item=>{const active=item===categoryButton;item.classList.toggle('is-active',active);item.setAttribute('aria-pressed',String(active))});renderLibrary();return}const missedButton=event.target.closest('[data-missed-action]');if(missedButton&&root.contains(missedButton)){onMissedAction(missedButton);return}const franchiseFilterButton=event.target.closest('[data-franchise-filter]');if(franchiseFilterButton&&root.contains(franchiseFilterButton)){franchiseFilter=franchiseFilterButton.dataset.franchiseFilter==='unassigned'?'unassigned':'all';renderFranchises();return}const assignButton=event.target.closest('[data-assign-action]');if(assignButton&&root.contains(assignButton)){await onAssignAction(assignButton);return}const franchiseButton=event.target.closest('[data-franchise-action]');if(franchiseButton&&root.contains(franchiseButton)){await onFranchiseAction(franchiseButton);return}const button=event.target.closest('[data-catalog-action]');if(!button||!root.contains(button))return;const action=button.dataset.catalogAction;if(action==='upload-artwork'){openUploadDialog();return}if(action==='bulk-upload-artwork'){await bulkUploadEntryArtwork(button);return}if(action==='remove-home-artwork'){await removeHomeArtworkFromCatalog(button);return}if(action==='find-missing-artwork'){await findEntriesWithoutArtwork(button);return}if(action==='dedupe-artwork'){await dedupeCatalogArtwork(button);return}if(action==='archive-artwork'){await manageArtwork(button.dataset.artPath,'archive');return}if(action==='restore-artwork'){await manageArtwork(button.dataset.artPath,'restore');return}if(action==='create'){openEditor(null);return}if(action==='from-personal'){openPersonalPicker();return}if(action==='bulk-add'){await bulkAddMyEntries(button);return}if(action==='find-duplicates'){findCollectionDuplicates();return}if(action==='find-orphans'){toggleOrphanFilter();return}if(action==='find-missing-max'){toggleMissingMaxFilter();return}if(action==='edit-match')return;const record=catalog.find(item=>item.catalogId===button.dataset.catalogId);if(!record)return;if(action==='edit'){try{await openEditor(record)}catch(failure){error='The catalog editor could not open: '+String(failure?.message||failure);renderStatus()}return}if(action==='unpublish'||action==='restore')updatePublication(record,action);if(action==='delete')deleteCatalogEntry(record)}  function onRootInput(event){if(event.target.matches('[data-catalog-search]')){search=event.target.value;renderList()}else if(event.target.matches('[data-artwork-library-search]')){librarySearch=event.target.value;renderLibrary()}else if(event.target.matches('[data-franchise-search]')){franchiseSearch=event.target.value;renderFranchises()}else if(event.target.matches('[data-assign-search]')&&assignState){assignState.search=event.target.value;refreshAssignList()}else if(event.target.matches('[data-missed-search]')&&missedState){missedState.search=event.target.value;refreshMissedList()}}  function onRootChange(event){if(event.target.matches('[data-assign-entry]')&&assignState){const entryId=event.target.dataset.assignEntry;event.target.checked?assignState.checked.add(entryId):assignState.checked.delete(entryId);const count=document.querySelector('[data-assign-count]');if(count)count.textContent=String(assignState.checked.size);return}if(event.target.matches('[data-catalog-collection]')){filter=event.target.value;renderList()}if(event.target.matches('[data-catalog-visibility]')){visibility=event.target.value;renderList()}}
  function franchiseEntryCount(id){return (context.entries||[]).filter(entry=>entry.franchiseId===id).length}
  function renderFranchises(){
    const root=document.querySelector('#catalog-management');if(!root)return;
    const status=root.querySelector('[data-franchise-status]');if(status)status.textContent=franchiseError||'';
    const list=root.querySelector('[data-franchise-list]');if(!list)return;
    const allFranchises=(context.franchises||[]).slice().sort((a,b)=>a.name.localeCompare(b.name));
    const entryCounts=new Map();(context.entries||[]).forEach(entry=>{if(entry.franchiseId)entryCounts.set(entry.franchiseId,(entryCounts.get(entry.franchiseId)||0)+1)});
    const unassignedCount=allFranchises.filter(fr=>!entryCounts.get(fr.id)).length;
    root.querySelectorAll('[data-franchise-filter]').forEach(button=>{const active=button.dataset.franchiseFilter===franchiseFilter;button.classList.toggle('is-active',active);button.setAttribute('aria-pressed',String(active));button.textContent=button.dataset.franchiseFilter==='unassigned'?'Unassigned ('+unassignedCount+')':'All ('+allFranchises.length+')'});
    renderMissedPanel(root);
    const query=franchiseSearch.trim().toLocaleLowerCase();
    let franchises=franchiseFilter==='unassigned'?allFranchises.filter(fr=>!entryCounts.get(fr.id)):allFranchises;
    if(query)franchises=franchises.filter(fr=>fr.name.toLocaleLowerCase().includes(query));
    list.innerHTML=franchises.length?franchises.map(fr=>{
      const count=entryCounts.get(fr.id)||0;
      return '<div class="franchise-row" data-franchise-row="'+esc(fr.id)+'"><input name="franchiseRename" value="'+esc(fr.name)+'" maxlength="100" aria-label="Franchise name"><span class="franchise-count">'+count+(count===1?' entry':' entries')+'</span><button type="button" data-franchise-action="assign" data-franchise-id="'+esc(fr.id)+'">Assign Entries</button><button type="button" data-franchise-action="rename" data-franchise-id="'+esc(fr.id)+'">Rename</button><button type="button" class="danger" data-franchise-action="delete" data-franchise-id="'+esc(fr.id)+'">Delete</button></div>'+(assignState&&assignState.franchiseId===fr.id?assignPanelMarkup(fr):'');
    }).join(''):(allFranchises.length?(query?'<p class="catalog-management-empty">No '+(franchiseFilter==='unassigned'?'unassigned ':'')+'franchises match \u201c'+esc(franchiseSearch.trim())+'\u201d.</p>':'<p class="catalog-management-empty">No unassigned franchises. Every franchise has entries assigned.</p>'):'<p class="catalog-management-empty">No franchises yet. Add your first franchise above, then pick it in any entry\'s Franchise dropdown.</p>');
  }

  /* Find Missed (v488, permanent from v492): small toggle left of the
     All/Unassigned filter in the Franchises heading. Read-only: lists
     entries with no valid franchise, changes no data. */
  function missedByCollection(){
    const valid=new Set((context.franchises||[]).map(fr=>fr.id));
    const grouped=new Map(collections.map(([id])=>[id,[]]));
    (context.entries||[]).forEach(entry=>{
      if(entry.franchiseId&&valid.has(entry.franchiseId))return;
      const bucket=grouped.get(personalCollectionId(entry));
      if(bucket)bucket.push(entry);
    });
    grouped.forEach(rows=>rows.sort((a,b)=>String(a.title||'').localeCompare(String(b.title||''),undefined,{sensitivity:'base'})));
    return grouped;
  }
  function missedListMarkup(grouped){
    const rows=grouped.get(missedState.tab)||[];
    const query=normalize(missedState.search);
    const visible=query?rows.filter(entry=>normalize(entry.title).includes(query)):rows;
    if(!visible.length)return '<p class="catalog-management-empty">'+(rows.length?'No missed entries match \u201c'+esc(missedState.search.trim())+'\u201d in '+esc(labelFor(missedState.tab))+'.':'No missed franchises in '+esc(labelFor(missedState.tab))+'. All tagged.')+'</p>';
    return visible.map(entry=>'<div class="franchise-assign-row franchise-missed-row"><span>'+esc(entry.title)+'</span></div>').join('');
  }
  function renderMissedPanel(root){
    const grouped=missedByCollection();
    const total=[...grouped.values()].reduce((sum,rows)=>sum+rows.length,0);
    const toggle=root.querySelector('[data-missed-action="toggle"]');
    if(toggle){toggle.textContent='Find Missed \u00b7 '+total;toggle.classList.toggle('is-active',Boolean(missedState));toggle.setAttribute('aria-pressed',String(Boolean(missedState)))}
    const host=root.querySelector('[data-missed-host]');if(!host)return;
    if(!missedState){host.innerHTML='';return}
    const tabs=collections.map(([id,label])=>'<button type="button" class="'+(missedState.tab===id?'is-active':'')+'" data-missed-action="tab" data-missed-tab="'+esc(id)+'" aria-pressed="'+(missedState.tab===id)+'">'+esc(label)+' \u00b7 '+(grouped.get(id)||[]).length+'</button>').join('');
    host.innerHTML='<div class="franchise-assign-panel franchise-missed-panel" data-missed-panel>'
      +'<div class="franchise-assign-tabs" role="group" aria-label="Collection">'+tabs+'</div>'
      +'<div class="franchise-assign-tools"><input type="search" data-missed-search value="'+esc(missedState.search)+'" placeholder="Search missed entries..." autocomplete="off" aria-label="Search missed entries">'
      +'<button type="button" data-missed-action="close">Close</button></div>'
      +'<div class="franchise-assign-list" data-missed-list>'+missedListMarkup(grouped)+'</div></div>';
  }
  function refreshMissedList(){
    const root=document.querySelector('#catalog-management');if(!root||!missedState)return;
    const list=root.querySelector('[data-missed-list]');if(list)list.innerHTML=missedListMarkup(missedByCollection());
  }
  function onMissedAction(button){
    const action=button.dataset.missedAction;
    if(action==='toggle')missedState=missedState?null:{tab:'anime movies',search:''};
    else if(action==='close')missedState=null;
    else if(action==='tab'&&missedState)missedState.tab=button.dataset.missedTab;
    else return;
    renderFranchises();
  }
  /* END Find Missed */

  const assignTabs=[['gaming','Gaming'],['dlc','Game DLCs'],['anime','Anime'],['anime movies','Anime Movies']];
  function assignVisibleEntries(){
    if(!assignState)return[];
    const query=normalize(assignState.search);
    return (context.entries||[]).filter(entry=>personalCollectionId(entry)===assignState.tab&&(!query||normalize(entry.title).includes(query)))
      .sort((a,b)=>String(a.title||'').localeCompare(String(b.title||''),undefined,{sensitivity:'base'}));
  }
  function assignListMarkup(){
    const visible=assignVisibleEntries();
    if(!visible.length)return '<p class="catalog-management-empty">No entries match.</p>';
    return visible.map(entry=>{
      const other=entry.franchiseId&&entry.franchiseId!==assignState.franchiseId?franchiseNameForEntry(entry):'';
      return '<label class="franchise-assign-row"><input type="checkbox" data-assign-entry="'+esc(entry.id)+'"'+(assignState.checked.has(entry.id)?' checked':'')+'><span>'+esc(entry.title)+(other?' <small>(now: '+esc(other)+')</small>':'')+'</span></label>';
    }).join('');
  }
  function assignPanelMarkup(fr){
    const tabs=assignTabs.map(([id,label])=>'<button type="button" class="'+(assignState.tab===id?'is-active':'')+'" data-assign-action="tab" data-assign-tab="'+id+'" aria-pressed="'+(assignState.tab===id)+'">'+label+'</button>').join('');
    return '<div class="franchise-assign-panel" data-assign-panel="'+esc(fr.id)+'">'
      +'<div class="franchise-assign-tabs" role="group" aria-label="Collection">'+tabs+'</div>'
      +'<div class="franchise-assign-tools"><input type="search" data-assign-search value="'+esc(assignState.search)+'" placeholder="Search entries..." autocomplete="off" aria-label="Search entries">'
      +'<button type="button" data-assign-action="select-all">Select all visible</button>'
      +'<button type="button" class="primary" data-assign-action="save">Assign (<span data-assign-count>'+assignState.checked.size+'</span>)</button>'
      +'<button type="button" data-assign-action="close">Close</button></div>'
      +(assignState.message?'<p class="franchise-assign-message" role="status">'+esc(assignState.message)+'</p>':'')
      +'<div class="franchise-assign-list" data-assign-list>'+assignListMarkup()+'</div></div>';
  }
  function refreshAssignList(){
    const root=document.querySelector('#catalog-management');if(!root||!assignState)return;
    const list=root.querySelector('[data-assign-list]');if(list)list.innerHTML=assignListMarkup();
    const count=root.querySelector('[data-assign-count]');if(count)count.textContent=String(assignState.checked.size);
  }
  async function onAssignAction(button){
    if(!assignState)return;
    const action=button.dataset.assignAction;
    if(action==='close'){assignState=null;renderFranchises();return}
    if(action==='tab'){assignState.tab=button.dataset.assignTab;assignState.message='';renderFranchises();return}
    if(action==='select-all'){
      const visible=assignVisibleEntries(),allChecked=visible.length&&visible.every(entry=>assignState.checked.has(entry.id));
      visible.forEach(entry=>allChecked?assignState.checked.delete(entry.id):assignState.checked.add(entry.id));
      refreshAssignList();return;
    }
    if(action==='save'){
      if(typeof context.saveFranchiseAssignments!=='function'){assignState.message='Assignment saving is unavailable.';renderFranchises();return}
      const franchiseId=assignState.franchiseId,checked=new Set(assignState.checked);
      button.disabled=true;button.textContent='Assigning...';
      try{
        await context.saveFranchiseAssignments(franchiseId,[...checked]);
        context.entries=(context.entries||[]).map(entry=>checked.has(entry.id)?{...entry,franchiseId}:(entry.franchiseId===franchiseId?{...entry,franchiseId:undefined}:entry));
        assignState.message='';
      }catch(failure){assignState.message=failure.message||'Assignments could not be saved.'}
      renderFranchises();
    }
  }
  async function saveFranchiseList(next,removedId){
    if(typeof context.saveFranchises!=='function')throw new Error('Franchise saving is unavailable.');
    await context.saveFranchises(next,removedId||'');
    context.franchises=next;
    if(removedId)context.entries=(context.entries||[]).map(entry=>entry.franchiseId===removedId?{...entry,franchiseId:undefined}:entry);
  }
  async function onFranchiseSubmit(event){
    if(!event.target.matches('[data-franchise-add-form]'))return;
    event.preventDefault();
    const input=event.target.elements.namedItem('franchiseName'),name=String(input?.value||'').trim();
    franchiseError='';
    if(!name){franchiseError='Enter a franchise name first.';renderFranchises();return}
    if((context.franchises||[]).some(fr=>fr.name.toLocaleLowerCase()===name.toLocaleLowerCase())){franchiseError='That franchise already exists.';renderFranchises();return}
    try{
      await saveFranchiseList([...(context.franchises||[]),{id:crypto.randomUUID(),name}]);
    }catch(failure){franchiseError=failure.message||'The franchise could not be saved.';renderFranchises()}
  }
  async function onFranchiseAction(button){
    const id=button.dataset.franchiseId,action=button.dataset.franchiseAction;
    const current=(context.franchises||[]).find(fr=>fr.id===id);if(!current)return;
    franchiseError='';
    if(action==='assign'){
      if(assignState&&assignState.franchiseId===id){assignState=null}
      else assignState={franchiseId:id,tab:'gaming',search:current.name,message:'',checked:new Set((context.entries||[]).filter(entry=>entry.franchiseId===id).map(entry=>entry.id))};
      renderFranchises();return;
    }
    try{
      if(action==='rename'){
        const row=button.closest('[data-franchise-row]'),name=String(row?.querySelector('input[name="franchiseRename"]')?.value||'').trim();
        if(!name){franchiseError='Franchise name cannot be empty.';renderFranchises();return}
        if((context.franchises||[]).some(fr=>fr.id!==id&&fr.name.toLocaleLowerCase()===name.toLocaleLowerCase())){franchiseError='That franchise already exists.';renderFranchises();return}
        await saveFranchiseList((context.franchises||[]).map(fr=>fr.id===id?{...fr,name}:fr));
      }else if(action==='delete'){
        const count=franchiseEntryCount(id);
        if(!window.confirm('Delete franchise "'+current.name+'"?'+(count?' '+count+(count===1?' entry':' entries')+' will lose this franchise.':'')+' This cannot be undone.'))return;
        await saveFranchiseList((context.franchises||[]).filter(fr=>fr.id!==id),id);
      }
    }catch(failure){franchiseError=failure.message||'The franchise could not be saved.';renderFranchises()}
  }
  async function setupPage(nextContext){if(!isEnabled())return;context={entries:Array.isArray(nextContext?.entries)?nextContext.entries:[],categories:Array.isArray(nextContext?.categories)?nextContext.categories:[],franchises:Array.isArray(nextContext?.franchises)?nextContext.franchises:[],saveFranchises:typeof nextContext?.saveFranchises==='function'?nextContext.saveFranchises:null,saveFranchiseAssignments:typeof nextContext?.saveFranchiseAssignments==='function'?nextContext.saveFranchiseAssignments:null};const root=document.querySelector('#catalog-management');if(!root)return;root.addEventListener('click',onRootClick);root.addEventListener('input',onRootInput);root.addEventListener('change',onRootChange);root.addEventListener('submit',onFranchiseSubmit);setView(view==='franchises'?'franchises':'catalog',true,view==='franchises');resetLibraryView(document.querySelector('#catalog-management'));await loadCatalog()}
  window.archiveCatalogManagement=Object.freeze({isEnabled,pageMarkup,setupPage});
})();
