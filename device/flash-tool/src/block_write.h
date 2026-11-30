#ifndef FLASH_BLOCK_WRITE_H
#define FLASH_BLOCK_WRITE_H

#define BLOCK_WRITE_CAPABILITY 128u
#define STAGE_BLOCK 20u
#define STAGE_BLOCK_SECTOR 21u
#define COMMIT_BLOCK 22u
#define BLOCK_BYTES 0x10000u
#define BLOCK_SECTOR_BYTES 0x1000u
#define BLOCK_SECTORS 16u
#define ASSET_ARCHIVE_START 0x111000u
#define RESCUE_START 0xFF0000u

typedef struct {
  u32 session, address, mask, pending, crc;
} BlockWrite;

static int block_write_start(BlockWrite *job, u32 session, u32 address,
                             u32 mask, u32 crc, u32 magic, u32 archive_length){
  job->mask=0;
  if(magic!=0x32435241u || archive_length>RESCUE_START-ASSET_ARCHIVE_START-16u ||
     (address & (BLOCK_BYTES-1u)) || address<ASSET_ARCHIVE_START ||
     address>=RESCUE_START || address+BLOCK_BYTES>ASSET_ARCHIVE_START+16u+archive_length ||
     !mask || mask>0xFFFFu) return 0;
  for(u32 i=0;i<BLOCK_SECTORS;i++)
    block_read_sector(address+i*BLOCK_SECTOR_BYTES,block_sector_data(i));
  *job=(BlockWrite){session,address,mask,mask,crc};
  return 1;
}

static int block_write_stage(BlockWrite *job, u32 session, u32 address, const u8 *data){
  if(!job->mask || session!=job->session || address<job->address ||
     address-job->address>=BLOCK_BYTES || (address & (BLOCK_SECTOR_BYTES-1u))) return 0;
  u32 index=(address-job->address)/BLOCK_SECTOR_BYTES, bit=1u<<index;
  if(!(job->pending & bit)) return 0;
  u8 *target=block_sector_data(index);
  for(u32 i=0;i<BLOCK_SECTOR_BYTES;i++) target[i]=data[i];
  job->pending &= ~bit;
  return 1;
}

/* Validate the entire staged image before issuing any erase. A commit is single-use. */
static int block_write_commit(BlockWrite *job, u32 session, u32 address, u32 expected, u32 *actual){
  if(!job->mask || job->pending || session!=job->session || address!=job->address || expected!=job->crc)
    return 0;
  u32 mask=job->mask;
  job->mask=0;
  u32 crc=0xFFFFFFFFu;
  for(u32 i=0;i<BLOCK_SECTORS;i++) crc=crc32_buf(crc,block_sector_data(i),BLOCK_SECTOR_BYTES);
  *actual=crc ^ 0xFFFFFFFFu;
  if(*actual!=expected) return 2;
  for(u32 i=0;i<BLOCK_SECTORS;i++){
    if(mask & (1u<<i)) block_program_sector(address+i*BLOCK_SECTOR_BYTES,block_sector_data(i));
  }
  *actual=crc32_flash(address,BLOCK_BYTES);
  return *actual==expected ? 1 : 3;
}

#endif
